import type { MetricsRange, MetricsRow, Sample } from '../shared/api.ts';
import type { Db } from './db.ts';
import type { Engine } from './ssh/engine.ts';

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SPARK = 30;

const row = (s: Sample): MetricsRow => [s.ts, s.cpu, s.mem, s.disk, s.load[0], s.rx, s.tx];

function average(rows: MetricsRow[], ts: number): MetricsRow {
	const avg = (i: number) => {
		let sum = 0;
		let n = 0;
		for (const r of rows) {
			const v = r[i];
			if (typeof v === 'number') {
				sum += v;
				n++;
			}
		}
		// charts need no more, and fifteen digits per value would be most of what the browser downloads
		return n ? Math.round((100 * sum) / n) / 100 : null;
	};
	return [ts, avg(1), avg(2) ?? 0, avg(3) ?? 0, avg(4) ?? 0, avg(5), avg(6)];
}

/** Raw samples for an hour in memory, minute averages for a day and quarter-hour averages for 30 days on disk. */
export class History {
	readonly #raw = new Map<number, MetricsRow[]>();
	readonly #sparks = new Map<number, number[]>();
	readonly #db: Db;
	readonly #put;
	readonly #quarter;
	readonly #read;

	constructor(db: Db, engine: Engine) {
		this.#db = db;
		this.#put = db.prepare('INSERT OR REPLACE INTO metrics VALUES (?, 60, ?, ?, ?, ?, ?, ?, ?)');
		this.#quarter = db.prepare(`INSERT OR REPLACE INTO metrics
			SELECT server_id, 900, ?, round(avg(cpu), 2), round(avg(mem), 2), round(avg(disk), 2), round(avg(load), 2), round(avg(rx), 2), round(avg(tx), 2)
			FROM metrics WHERE server_id = ? AND step = 60 AND ts >= ? AND ts < ? GROUP BY server_id`);
		this.#read = db.prepare('SELECT ts, cpu, mem, disk, load, rx, tx FROM metrics WHERE server_id = ? AND step = ? AND ts >= ? ORDER BY ts');
		engine.on('sample', (h, s) => this.#add(h.id, s));
		engine.on('removed', (id) => {
			this.#raw.delete(id);
			this.#sparks.delete(id);
		});
	}

	#stored(id: number, step: 60 | 900, from: number): MetricsRow[] {
		return (this.#read.all(id, step, from) as Record<string, number | null>[]).map((r) => [r.ts, r.cpu, r.mem, r.disk, r.load, r.rx, r.tx] as MetricsRow);
	}

	#add(id: number, s: Sample) {
		let raw = this.#raw.get(id);
		if (!raw) this.#raw.set(id, (raw = []));
		const last = raw.at(-1);
		const minute = Math.floor(s.ts / MINUTE) * MINUTE;
		if (last && last[0] < minute) this.#rollUp(id, raw, Math.floor(last[0] / MINUTE) * MINUTE);
		raw.push(row(s));
		const old = raw.findIndex((r) => r[0] >= s.ts - HOUR);
		if (old > 0) raw.splice(0, old);
	}

	#rollUp(id: number, raw: MetricsRow[], minute: number) {
		const avg = average(raw.slice(raw.findIndex((r) => r[0] >= minute)), minute);
		this.#put.run(id, ...avg);
		const quarter = Math.floor(minute / QUARTER) * QUARTER;
		this.#quarter.run(quarter, id, quarter, quarter + QUARTER);
		if (avg[1] !== null) {
			const spark = this.spark(id);
			spark.push(avg[1]);
			if (spark.length > SPARK) spark.shift();
		}
	}

	/** CPU per minute for the last half hour. */
	spark(id: number): number[] {
		let s = this.#sparks.get(id);
		if (!s) {
			s = this.#stored(id, 60, Date.now() - SPARK * MINUTE).flatMap((r) => r[1] ?? []);
			this.#sparks.set(id, s);
		}
		return s;
	}

	query(id: number, range: MetricsRange): MetricsRow[] {
		const now = Date.now();
		if (range === '30d') return this.#stored(id, 900, now - 30 * DAY);
		if (range === '24h') return this.#stored(id, 60, now - DAY);
		const raw = this.#raw.get(id) ?? [];
		const from = raw[0]?.[0] ?? now;
		// after a restart the first part of the hour only exists as minutes
		return [...this.#stored(id, 60, now - HOUR).filter((r) => r[0] + MINUTE <= from), ...raw];
	}

	prune() {
		const now = Date.now();
		// naming the servers lets the primary key find the old rows, without reading the whole table
		const old = this.#db.prepare('DELETE FROM metrics WHERE server_id IN (SELECT id FROM servers) AND step = ? AND ts < ?');
		old.run(60, now - DAY);
		old.run(900, now - 30 * DAY);
	}
}

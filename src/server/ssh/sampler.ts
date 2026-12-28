import type { ClientChannel } from 'ssh2';
import type { Sample } from '../../shared/api.ts';
import { type Counters, parseSample } from '../parse/metrics.ts';
import { type Host, hangUp } from './host.ts';
import { sh } from './sh.ts';

const VIEWED = 5_000;
const BACKGROUND = 60_000;
const OVERDUE = 12_000;

/** Answers one sample per input line, so the panel sets the pace and the loop ends with the channel. */
export const sampleCmd = sh`if df -Pkl / >/dev/null 2>&1; then d='df -Pkl'; else d='df -Pk'; fi
while read -r _; do
echo @stat; head -n 1 /proc/stat
echo @mem; grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo
echo @load; cat /proc/loadavg
echo @up; cat /proc/uptime
echo @net; cat /proc/net/dev
echo @df; $d 2>/dev/null
echo @end
done`;

export class Sampler {
	last: Sample | null = null;
	readonly #host: Host;
	readonly #emit: (s: Sample) => void;
	#channel: ClientChannel | null = null;
	#prev: Counters | null = null;
	#text = '';
	#asked = 0; // when the unanswered request was sent, 0 when none is
	#firstByte = 0;
	#timer: NodeJS.Timeout | null = null;
	#watch: NodeJS.Timeout | null = null;
	#viewed = false;
	#run = 0;

	constructor(host: Host, emit: (s: Sample) => void) {
		this.#host = host;
		this.#emit = emit;
	}

	get viewed() {
		return this.#viewed;
	}
	set viewed(v: boolean) {
		if (this.#viewed === v) return;
		this.#viewed = v;
		if (this.#channel && !this.#asked) this.#schedule(v ? 0 : BACKGROUND);
	}

	start() {
		this.stop();
		void this.#open(this.#run);
	}
	stop() {
		this.#run++;
		if (this.#timer) clearTimeout(this.#timer);
		if (this.#watch) clearTimeout(this.#watch);
		this.#timer = this.#watch = null;
		if (this.#channel) hangUp(this.#channel);
		this.#channel = null;
		this.#prev = null;
		this.#asked = 0;
	}

	async #open(run: number) {
		try {
			const ch = await this.#host.spawn(sampleCmd);
			if (run !== this.#run) return hangUp(ch);
			this.#channel = ch;
			this.#text = '';
			ch.stderr.resume();
			ch.on('error', () => {});
			ch.on('data', (d: Buffer) => run === this.#run && this.#read(d));
			ch.on('close', () => run === this.#run && this.#restart('Metrics stopped'));
			this.#ask();
		} catch {
			if (run === this.#run) this.#restart('Metrics could not start');
		}
	}

	#restart(why: string) {
		this.stop();
		if (!this.#host.up) return;
		this.#host.setState('degraded', why);
		const run = this.#run;
		this.#timer = setTimeout(() => void this.#open(run), 10_000);
	}

	#schedule(ms: number) {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = setTimeout(() => this.#ask(), ms);
	}

	#ask() {
		if (!this.#channel || this.#asked) return;
		this.#asked = Date.now();
		this.#firstByte = 0;
		this.#channel.write('\n');
		this.#watch = setTimeout(() => {
			this.#host.setState('degraded', 'Metrics are not answering');
			this.#watch = setTimeout(() => this.#restart('Metrics are not answering'), 4 * OVERDUE);
		}, OVERDUE);
	}

	#read(d: Buffer) {
		if (!this.#asked) return; // only answers count, so a server cannot flood the panel
		this.#firstByte ||= Date.now();
		// only the new part, and what may have begun before it, can hold the marker
		const from = Math.max(0, this.#text.length - 4);
		this.#text += d.toString('utf8');
		const end = this.#text.indexOf('@end\n', from);
		if (end < 0) {
			if (this.#text.length > 1_000_000) this.#restart('Metrics are not readable');
			return;
		}
		const parsed = parseSample(this.#text.slice(0, end), Date.now(), this.#firstByte - this.#asked, this.#prev);
		this.#text = '';
		this.#asked = 0;
		if (this.#watch) clearTimeout(this.#watch);
		this.#watch = null;
		if (!parsed) return this.#restart('Metrics are not readable');
		const first = this.#prev === null;
		this.#prev = parsed.counters;
		this.last = parsed.sample;
		this.#host.setState('online');
		this.#emit(parsed.sample);
		// rates need two readings, so the second one follows at once
		this.#schedule(first ? 1_000 : this.#viewed ? VIEWED : BACKGROUND);
	}
}

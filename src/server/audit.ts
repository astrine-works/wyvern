import type { AuditEntry } from '../shared/api.ts';
import type { Db } from './db.ts';

export class Audit {
	readonly #db: Db;
	readonly #emit: (e: AuditEntry) => void;
	readonly #insert;
	constructor(db: Db, emit: (e: AuditEntry) => void) {
		this.#db = db;
		this.#emit = emit;
		this.#insert = db.prepare('INSERT INTO audit (ts, server_id, server_name, action, detail, ok, ip) VALUES (?, ?, ?, ?, ?, ?, ?)');
	}
	add(e: Omit<AuditEntry, 'id' | 'ts'>) {
		const entry = { ...e, detail: e.detail.slice(0, 2000), ts: Date.now() };
		const { lastInsertRowid } = this.#insert.run(entry.ts, entry.serverId, entry.serverName, entry.action, entry.detail, Number(entry.ok), entry.ip);
		this.#emit({ id: Number(lastInsertRowid), ...entry });
	}
	list(opts: { before?: number; serverId?: number; limit: number }): AuditEntry[] {
		const rows = this.#db
			.prepare('SELECT * FROM audit WHERE id < ? AND (? IS NULL OR server_id = ?) ORDER BY id DESC LIMIT ?')
			.all(opts.before ?? Number.MAX_SAFE_INTEGER, opts.serverId ?? null, opts.serverId ?? null, opts.limit) as Record<string, unknown>[];
		return rows.map((r) => ({
			id: r.id as number,
			ts: r.ts as number,
			serverId: r.server_id as number | null,
			serverName: r.server_name as string | null,
			action: r.action as string,
			detail: r.detail as string,
			ok: r.ok === 1,
			ip: r.ip as string | null,
		}));
	}
}

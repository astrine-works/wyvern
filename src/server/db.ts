import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Append only. A released migration never changes.
const migrations: string[] = [
	`
	CREATE TABLE users (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE,
		password TEXT NOT NULL,
		totp TEXT NOT NULL,
		totp_step INTEGER NOT NULL DEFAULT 0
	) STRICT;
	CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
		created INTEGER NOT NULL,
		last_seen INTEGER NOT NULL,
		reauth_until INTEGER NOT NULL,
		ip TEXT NOT NULL,
		agent TEXT NOT NULL
	) STRICT;
	CREATE TABLE servers (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		host TEXT NOT NULL,
		port INTEGER NOT NULL,
		user TEXT NOT NULL,
		jump_id INTEGER REFERENCES servers,
		tags TEXT NOT NULL DEFAULT '[]',
		caps TEXT,
		certs TEXT NOT NULL DEFAULT '[]',
		created INTEGER NOT NULL
	) STRICT;
	CREATE TABLE credentials (
		server_id INTEGER PRIMARY KEY REFERENCES servers ON DELETE CASCADE,
		kind TEXT NOT NULL,
		public_key TEXT NOT NULL,
		private_key TEXT NOT NULL
	) STRICT;
	CREATE TABLE host_keys (
		server_id INTEGER PRIMARY KEY REFERENCES servers ON DELETE CASCADE,
		type TEXT NOT NULL,
		key TEXT NOT NULL,
		fingerprint TEXT NOT NULL,
		confirmed INTEGER NOT NULL
	) STRICT;
	CREATE TABLE metrics (
		server_id INTEGER NOT NULL REFERENCES servers ON DELETE CASCADE,
		step INTEGER NOT NULL,
		ts INTEGER NOT NULL,
		cpu REAL, mem REAL NOT NULL, disk REAL NOT NULL, load REAL NOT NULL, rx REAL, tx REAL,
		PRIMARY KEY (server_id, step, ts)
	) STRICT, WITHOUT ROWID;
	CREATE TABLE audit (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		ts INTEGER NOT NULL,
		server_id INTEGER,
		server_name TEXT,
		action TEXT NOT NULL,
		detail TEXT NOT NULL,
		ok INTEGER NOT NULL,
		ip TEXT
	) STRICT;
	CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
	CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
	CREATE TABLE snippets (
		id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE,
		script TEXT NOT NULL,
		sudo INTEGER NOT NULL
	) STRICT;
	CREATE TABLE alert_rules (
		id INTEGER PRIMARY KEY,
		kind TEXT NOT NULL,
		threshold REAL NOT NULL,
		minutes INTEGER NOT NULL,
		tag TEXT,
		enabled INTEGER NOT NULL DEFAULT 1
	) STRICT;
	INSERT INTO alert_rules (kind, threshold, minutes) VALUES
		('offline', 0, 2), ('disk', 90, 0), ('memory', 95, 5), ('unit', 0, 0), ('cert', 14, 0);
	CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
	`,
	`
	CREATE TABLE dismissed_alerts (
		key TEXT PRIMARY KEY,
		server_id INTEGER NOT NULL REFERENCES servers ON DELETE CASCADE,
		severity TEXT NOT NULL
	) STRICT, WITHOUT ROWID;
	CREATE TABLE repos (
		server_id INTEGER NOT NULL REFERENCES servers ON DELETE CASCADE,
		path TEXT NOT NULL,
		deploy TEXT NOT NULL DEFAULT '',
		deploy_sudo INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (server_id, path)
	) STRICT, WITHOUT ROWID;
	`,
];

export type Db = DatabaseSync;

export const dbPath = (dir: string) => join(dir, 'wyvern.db');

/** A consistent copy, safe while the panel is running. */
export function backupTo(db: Db, file: string) {
	closeSync(openSync(file, 'wx', 0o600)); // private before anything is in it
	try {
		db.prepare('VACUUM INTO ?').run(file);
	} catch (e) {
		rmSync(file);
		throw e;
	}
}

export function openDb(dir: string): Db {
	const file = dbPath(dir);
	closeSync(openSync(file, 'a', 0o600)); // SQLite would create it readable for everyone
	chmodSync(file, 0o600);
	const db = new DatabaseSync(file, { timeout: 5000 });
	db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');

	const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
	if (version > migrations.length) {
		db.close();
		throw new Error(`${file} was written by a newer Wyvern. Update Wyvern, or restore a backup.`);
	}
	for (let v = version; v < migrations.length; v++) {
		if (v > 0) {
			const backups = join(dir, 'backups');
			mkdirSync(backups, { recursive: true, mode: 0o700 });
			const copy = join(backups, `before-migration-${v + 1}.db`);
			if (existsSync(copy)) rmSync(copy);
			backupTo(db, copy);
		}
		db.exec('BEGIN IMMEDIATE');
		try {
			db.exec(migrations[v]!);
			db.exec(`PRAGMA user_version = ${v + 1}`);
			db.exec('COMMIT');
		} catch (e) {
			db.exec('ROLLBACK');
			throw e;
		}
	}
	return db;
}

/** A backup name that does not exist yet, in <data>/backups. */
export function nextBackup(dir: string): string {
	const backups = join(dir, 'backups');
	mkdirSync(backups, { recursive: true, mode: 0o700 });
	const taken = new Set(readdirSync(backups));
	const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
	let name = `wyvern-${stamp}.db`;
	for (let i = 1; taken.has(name); i++) name = `wyvern-${stamp}-${i}.db`;
	return join(backups, name);
}

export class Settings {
	readonly #get;
	readonly #set;
	readonly #del;
	constructor(db: Db) {
		this.#get = db.prepare('SELECT value FROM settings WHERE key = ?');
		this.#set = db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
		this.#del = db.prepare('DELETE FROM settings WHERE key = ?');
	}
	get(key: string): string | null {
		return (this.#get.get(key) as { value: string } | undefined)?.value ?? null;
	}
	set(key: string, value: string) {
		this.#set.run(key, value);
	}
	delete(key: string) {
		this.#del.run(key);
	}
}

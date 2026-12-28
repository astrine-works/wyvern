import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { SessionInfo } from '../shared/api.ts';
import { base32, checkPassword, checkTotp, hashPassword, sameText, sha256, token, type Vault } from './crypto.ts';
import type { Db, Settings } from './db.ts';
import { ApiError } from './errors.ts';

const DAY = 86_400_000;
const IDLE = 7 * DAY;
const LIFETIME = 30 * DAY;
const REAUTH = 5 * 60_000;
const WINDOW = 15 * 60_000;

export interface Session {
	id: string;
	userId: number;
	user: string;
	reauthUntil: number;
}

/** Counts attempts before they are checked, so parallel guesses cannot slip through. */
export class Limiter {
	readonly #hits = new Map<string, { n: number; reset: number }>();
	readonly #max: number;
	constructor(max: number) {
		this.#max = max;
	}
	take(key: string) {
		const now = Date.now();
		if (this.#hits.size > 10_000) for (const [k, h] of this.#hits) if (h.reset <= now) this.#hits.delete(k);
		let hit = this.#hits.get(key);
		if (!hit || hit.reset <= now) this.#hits.set(key, (hit = { n: 0, reset: now + WINDOW }));
		if (hit.n >= this.#max) {
			throw new ApiError('rate-limited', `Too many attempts. Try again in ${Math.ceil((hit.reset - now) / 60_000)} min.`);
		}
		hit.n++;
	}
	clear(key: string) {
		this.#hits.delete(key);
	}
}

/** IPv6 clients usually own a whole /64. Written out in full, since "::" may stand for part of it. */
export function network(ip: string): string {
	const [address] = ip.split('%') as [string];
	if (isIP(address) !== 6) return ip;
	const mapped = /^::ffff:([\d.]+)$/i.exec(address)?.[1];
	if (mapped) return mapped;
	const [head, tail] = address.split('::').map((s) => s.split(':').filter(Boolean)) as [string[], string[]?];
	const missing = 8 - head.length - (tail ?? []).reduce((n, g) => n + (g.includes('.') ? 2 : 1), 0);
	const groups = tail ? [...head, ...Array<string>(missing).fill('0'), ...tail] : head;
	return groups.slice(0, 4).map((g) => Number.parseInt(g, 16).toString(16)).join(':');
}

interface UserRow {
	id: number;
	name: string;
	password: string;
	totp: string;
	totp_step: number;
}

export class Auth {
	readonly #db: Db;
	readonly #settings: Settings;
	readonly #vault: Vault;
	/** See Options.skipCode. */
	readonly skipCode: boolean;
	readonly #perIp = new Limiter(8);
	readonly #total = new Limiter(100);
	/** Codes tried with the right password, from anywhere. Six digits do not hold out against 100 tries every 15 minutes. */
	readonly #codes = new Limiter(10);
	/** Setup in progress: the TOTP secret shown to the browser, kept until its first code is confirmed. */
	#pending: { secret: string; token: string } | null = null;
	// run for every request
	readonly #findSession;
	readonly #touchSession;

	constructor(db: Db, settings: Settings, vault: Vault, skipCode = false) {
		this.#db = db;
		this.#settings = settings;
		this.#vault = vault;
		this.skipCode = skipCode;
		this.#findSession = db.prepare('SELECT s.*, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.last_seen > ? AND s.created > ?');
		this.#touchSession = db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?');
	}

	get #owner(): UserRow | undefined {
		return this.#db.prepare('SELECT * FROM users LIMIT 1').get() as UserRow | undefined;
	}
	get needsSetup() {
		return !this.#owner;
	}

	/** A fresh one-time token. Only its hash is stored, and any earlier one stops working. */
	newSetupToken(): string {
		const t = token(24);
		this.#settings.set('setup-token', sha256(t));
		return t;
	}

	async #limited<T>(ip: string, fn: () => Promise<T>): Promise<T> {
		const key = network(ip);
		this.#total.take('all');
		this.#perIp.take(key);
		const result = await fn();
		this.#perIp.clear(key);
		return result;
	}

	#checkSetupToken(t: string) {
		const want = this.#settings.get('setup-token');
		if (!this.needsSetup || !want || !sameText(sha256(t), want)) {
			throw new ApiError('forbidden', 'This setup link is not valid any more. Restart Wyvern to print a new one.');
		}
	}

	beginSetup(ip: string, t: string): Promise<{ secret: string }> {
		return this.#limited(ip, async () => {
			this.#checkSetupToken(t);
			// a new link gets a new secret: whoever opened the old one has seen that
			const token = sha256(t);
			if (this.#pending?.token !== token) this.#pending = { secret: base32(randomBytes(20)), token };
			return { secret: this.#pending.secret };
		});
	}

	finishSetup(ip: string, agent: string, input: { token: string; name: string; password: string; code: string }): Promise<string> {
		return this.#limited(ip, async () => {
			this.#checkSetupToken(input.token);
			if (this.#pending?.token !== sha256(input.token)) throw new ApiError('bad-request', 'Open the setup link again.');
			const { secret } = this.#pending;
			const step = this.skipCode ? 0 : checkTotp(secret, input.code, 0);
			if (step === null) throw new ApiError('bad-request', 'That code does not match. Check the clock on your phone and on this machine.');
			const hash = await hashPassword(input.password);
			this.#checkSetupToken(input.token); // hashing took a while: someone else may have finished first
			const { lastInsertRowid } = this.#db
				.prepare('INSERT INTO users (name, password, totp, totp_step) VALUES (?, ?, ?, ?)')
				.run(input.name, hash, this.#vault.seal(secret, 'totp'), step);
			this.#settings.delete('setup-token');
			this.#pending = null;
			return this.#open(Number(lastInsertRowid), ip, agent);
		});
	}

	login(ip: string, agent: string, name: string, password: string, code: string): Promise<string> {
		return this.#limited(ip, async () => {
			const user = this.#owner;
			if (!user) throw new ApiError('forbidden', 'Wyvern is not set up yet.');
			const good = (await checkPassword(password, user.password)) && sameText(name.toLowerCase(), user.name.toLowerCase());
			if (good && !this.skipCode) this.#codes.take('all');
			const step = this.skipCode ? user.totp_step : checkTotp(this.#vault.open(user.totp, 'totp'), code, user.totp_step);
			// one message for every cause, so a guess reveals nothing
			if (!good || step === null) throw new ApiError('forbidden', 'Wrong name, password or code. A code works only once.');
			if (!this.skipCode) {
				const used = this.#db.prepare('UPDATE users SET totp_step = ? WHERE id = ? AND totp_step < ?').run(step, user.id, step);
				if (!used.changes) throw new ApiError('forbidden', 'Wrong name, password or code. A code works only once.');
				this.#codes.clear('all');
			}
			return this.#open(user.id, ip, agent);
		});
	}

	#open(userId: number, ip: string, agent: string): string {
		const t = token();
		const now = Date.now();
		this.#db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)').run(sha256(t), userId, now, now, now + REAUTH, ip, agent.slice(0, 200));
		return t;
	}

	session(t: string | undefined): Session | null {
		if (!t) return null;
		return this.sessionById(sha256(t));
	}
	sessionById(id: string): Session | null {
		const now = Date.now();
		const row = this.#findSession.get(id, now - IDLE, now - LIFETIME) as
			| { id: string; user_id: number; last_seen: number; reauth_until: number; name: string }
			| undefined;
		if (!row) return null;
		if (now - row.last_seen > 60_000) this.#touchSession.run(now, id);
		return { id: row.id, userId: row.user_id, user: row.name, reauthUntil: row.reauth_until };
	}

	reauth(ip: string, session: Session, password: string): Promise<number> {
		return this.#limited(ip, async () => {
			if (!(await checkPassword(password, this.#owner!.password))) throw new ApiError('forbidden', 'Wrong password.');
			const until = Date.now() + REAUTH;
			this.#db.prepare('UPDATE sessions SET reauth_until = ? WHERE id = ?').run(until, session.id);
			return until;
		});
	}

	/** Ends every session, also this one: its cookie may be what was stolen. Returns the token of a new one. */
	async changePassword(ip: string, agent: string, session: Session, password: string): Promise<string> {
		const hash = await hashPassword(password);
		this.#db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, session.userId);
		this.#db.prepare('DELETE FROM sessions').run();
		return this.#open(session.userId, ip, agent);
	}

	sessions(current: Session): SessionInfo[] {
		const rows = this.#db.prepare('SELECT * FROM sessions WHERE last_seen > ? ORDER BY last_seen DESC').all(Date.now() - IDLE) as {
			id: string;
			created: number;
			last_seen: number;
			ip: string;
			agent: string;
		}[];
		return rows.map((r) => ({ id: r.id, created: r.created, lastSeen: r.last_seen, ip: r.ip, agent: r.agent, current: r.id === current.id }));
	}
	revoke(id: string) {
		this.#db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
	}
	prune() {
		const now = Date.now();
		this.#db.prepare('DELETE FROM sessions WHERE last_seen < ? OR created < ?').run(now - IDLE, now - LIFETIME);
	}

	/** Forgets the owner's password, TOTP and sessions. Servers and keys stay. */
	reset(): string {
		this.#db.prepare('DELETE FROM users').run();
		this.#pending = null;
		return this.newSetupToken();
	}
}

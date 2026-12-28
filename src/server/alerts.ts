import type { Alert, AlertRule, Channels } from '../shared/api.ts';
import type { Certs } from './actions/network.ts';
import type { Vault } from './crypto.ts';
import type { Db, Settings } from './db.ts';
import { ApiError, message } from './errors.ts';
import type { Engine } from './ssh/engine.ts';
import type { Store } from './store.ts';

const DAY = 86_400_000;
const MAX_WAITING = 200;
const TOGETHER = 4; // from this many servers on, one message is for all of them
const names: Record<keyof Channels, string> = { discord: 'Discord', ntfy: 'ntfy', webhook: 'Webhook' };

type Condition = Pick<Alert, 'kind' | 'message' | 'severity'> & { key: string; minutes: number };

export class Alerts {
	/** Conditions that hold right now, with the time each was first seen. */
	readonly #since = new Map<string, number>();
	#active = new Map<string, Alert>();
	#sending: Promise<void> = Promise.resolve();
	#waiting = 0;
	readonly #db: Db;
	readonly #settings: Settings;
	readonly #vault: Vault;
	readonly #engine: Engine;
	readonly #store: Store;
	readonly #certs: Certs;
	readonly #changed: (alerts: Alert[]) => void;
	// both are read every few seconds
	readonly #readRules;
	readonly #readDismissed;

	constructor(d: { db: Db; settings: Settings; vault: Vault; engine: Engine; store: Store; certs: Certs }, changed: (alerts: Alert[]) => void) {
		this.#db = d.db;
		this.#readRules = d.db.prepare('SELECT * FROM alert_rules ORDER BY id');
		this.#readDismissed = d.db.prepare('SELECT key, severity FROM dismissed_alerts');
		this.#settings = d.settings;
		this.#vault = d.vault;
		this.#engine = d.engine;
		this.#store = d.store;
		this.#certs = d.certs;
		this.#changed = changed;
	}

	active(): Alert[] {
		return [...this.#active.values()].sort((a, b) => Number(b.severity === 'crit') - Number(a.severity === 'crit') || b.since - a.since);
	}

	rules(): AlertRule[] {
		return (this.#readRules.all() as unknown as (Omit<AlertRule, 'enabled'> & { enabled: number })[]).map((r) => ({
			...r,
			enabled: r.enabled === 1,
		}));
	}
	saveRule(r: Omit<AlertRule, 'id'>, id?: number) {
		const values = [r.kind, r.threshold, r.minutes, r.tag, Number(r.enabled)] as const;
		if (id === undefined) this.#db.prepare('INSERT INTO alert_rules (kind, threshold, minutes, tag, enabled) VALUES (?, ?, ?, ?, ?)').run(...values);
		else this.#db.prepare('UPDATE alert_rules SET kind = ?, threshold = ?, minutes = ?, tag = ?, enabled = ? WHERE id = ?').run(...values, id);
		this.evaluate();
	}
	removeRule(id: number) {
		this.#db.prepare('DELETE FROM alert_rules WHERE id = ?').run(id);
		this.evaluate();
	}

	#dismissed(): Map<string, Alert['severity']> {
		const rows = this.#readDismissed.all() as { key: string; severity: Alert['severity'] }[];
		return new Map(rows.map((r) => [r.key, r.severity]));
	}
	/** Hides active alerts or brings them back. Returns the ones it changed. */
	dismiss(keys: string[], dismissed: boolean): Alert[] {
		const changed = [...new Set(keys)].flatMap((k) => this.#active.get(k) ?? []).filter((a) => a.dismissed !== dismissed);
		for (const a of changed) {
			if (dismissed) this.#db.prepare('INSERT OR REPLACE INTO dismissed_alerts VALUES (?, ?, ?)').run(a.key, a.serverId, a.severity);
			else this.#db.prepare('DELETE FROM dismissed_alerts WHERE key = ?').run(a.key);
			this.#active.set(a.key, { ...a, dismissed });
		}
		if (changed.length) this.#changed(this.active());
		return changed;
	}
	/** Whether a condition that is missing is really gone, rather than not looked at yet. */
	#known(serverId: number): boolean {
		const h = this.#engine.get(serverId);
		return h.up && h.sampler.last !== null && (h.failedUnits !== null || h.caps?.init !== 'systemd');
	}

	channels(): Channels {
		const sealed = this.#settings.get('channels');
		return sealed ? JSON.parse(this.#vault.open(sealed, 'channels')) : { discord: '', ntfy: '', webhook: '' };
	}
	saveChannels(c: Channels) {
		this.#settings.set('channels', this.#vault.seal(JSON.stringify(c), 'channels')); // webhook URLs are secrets
	}

	#conditions(): Map<string, Condition & { serverId: number; serverName: string }> {
		const out = new Map<string, Condition & { serverId: number; serverName: string }>();
		const rules = this.rules().filter((r) => r.enabled);
		for (const s of this.#store.servers()) {
			const h = this.#engine.get(s.id);
			const add = (key: string, c: Omit<Condition, 'key'>) => {
				const full = `${s.id} ${key}`;
				const held = out.get(full);
				if (!held || c.minutes < held.minutes) out.set(full, { ...c, key: full, serverId: s.id, serverName: s.name });
			};
			// these stop all monitoring of the server, so they do not depend on a rule
			if (h.state === 'hostkey-changed') add('hostkey', { kind: 'hostkey-changed', severity: 'crit', minutes: 0, message: 'host key changed' });
			if (h.state === 'auth-failed') add('auth', { kind: 'auth-failed', severity: 'crit', minutes: 0, message: 'login refused' });
			for (const r of rules) {
				if (r.tag && !s.tags.includes(r.tag)) continue;
				const { minutes } = r;
				if (r.kind === 'offline') {
					// trying again is not being back
					const still = h.state === 'connecting' && this.#active.has(`${s.id} offline`);
					if (h.state === 'offline' || still) add('offline', { kind: 'offline', severity: 'crit', minutes, message: 'offline' });
					continue;
				}
				if (r.kind === 'cert') {
					for (const c of this.#certs.of(s.id)) {
						if (c.expires === null) continue;
						const days = Math.floor((c.expires - Date.now()) / DAY);
						if (days > r.threshold) continue;
						add(`cert ${c.target}`, {
							kind: 'cert',
							severity: days < 3 ? 'crit' : 'warn',
							minutes,
							message: days < 0 ? `certificate for ${c.target} has expired` : `certificate for ${c.target} expires in ${days} d`,
						});
					}
					continue;
				}
				if (!h.up) continue;
				const m = h.sampler.last;
				if (r.kind === 'unit') {
					for (const u of h.failedUnits ?? []) add(`unit ${u}`, { kind: 'unit', severity: 'warn', minutes, message: `${u} failed` });
				} else if (m && r.kind === 'disk') {
					for (const d of m.disks) {
						if (d.pct >= r.threshold) add(`disk ${d.mount}`, { kind: 'disk', severity: d.pct >= 97 ? 'crit' : 'warn', minutes, message: `disk ${d.mount} ${Math.round(d.pct)}%` });
					}
				} else if (m && r.kind === 'memory' && m.mem >= r.threshold) {
					add('memory', { kind: 'memory', severity: 'warn', minutes, message: `memory ${Math.round(m.mem)}%` });
				} else if (m && r.kind === 'load' && m.load[0] >= r.threshold * (h.caps?.cpus ?? 1)) {
					add('load', { kind: 'load', severity: 'warn', minutes, message: `load ${m.load[0].toFixed(1)}` });
				}
			}
		}
		return out;
	}

	evaluate() {
		const now = Date.now();
		const conditions = this.#conditions();
		for (const key of this.#since.keys()) if (!conditions.has(key)) this.#since.delete(key);
		const dismissed = this.#dismissed();
		for (const key of dismissed.keys()) {
			if (conditions.has(key) || !this.#known(Number.parseInt(key, 10))) continue;
			dismissed.delete(key);
			this.#db.prepare('DELETE FROM dismissed_alerts WHERE key = ?').run(key);
		}
		const next = new Map<string, Alert>();
		for (const [key, { minutes, ...c }] of conditions) {
			const since = this.#since.get(key) ?? now;
			this.#since.set(key, since);
			if (now - since < minutes * 60_000) continue;
			const at = dismissed.get(key);
			next.set(key, { ...c, since, dismissed: at !== undefined && (at === 'crit' || c.severity === 'warn') });
		}
		// one that was dismissed and got worse counts as new
		const fired = [...next.values()].filter((a) => !a.dismissed && (this.#active.get(a.key)?.dismissed ?? true));
		// a server that went away has not recovered: its other alerts end quietly
		const cleared = [...this.#active.values()].filter((a) => !a.dismissed && !next.has(a.key) && this.#store.find(a.serverId) !== null && (this.#engine.get(a.serverId).up || a.kind === 'offline'));
		const same = !fired.length && next.size === this.#active.size && [...next].every(([k, a]) => this.#active.get(k)?.message === a.message && this.#active.get(k)?.dismissed === a.dismissed);
		this.#active = next;
		if (!same) this.#changed(this.active());
		this.#queue(fired, false);
		this.#queue(cleared, true);
	}

	/**
	 * One message per server and round, sent in order. A server reporting nonsense cannot crowd out the
	 * others. When many change at once, as with a lost network, they share one.
	 */
	#queue(alerts: Alert[], resolved: boolean) {
		const servers = [...Map.groupBy(alerts, (a) => a.serverId).values()];
		for (const list of servers.length >= TOGETHER ? [servers] : servers.map((s) => [s])) {
			if (this.#waiting >= MAX_WAITING) return console.error('Too many alerts are waiting to be sent. Dropping new ones.');
			this.#waiting++;
			this.#sending = this.#sending.then(() => this.#send(list, resolved)).finally(() => this.#waiting--);
		}
	}

	/** `servers` has the alerts of one server per entry. */
	async #send(servers: Alert[][], resolved: boolean) {
		const channels = this.channels();
		const upTo = (max: number, list: string[], between: string) => list.slice(0, max).join(between) + (list.length > max ? ` and ${list.length - max} more` : '');
		const lines = servers.map((alerts) => `${alerts[0]!.serverName}: ${upTo(servers.length > 1 ? 2 : 5, alerts.map((a) => a.message), ', ')}`);
		const text = `${resolved ? 'Resolved: ' : ''}${lines.length > 1 ? `${lines.length} servers\n` : ''}${upTo(20, lines, '\n')}`.slice(0, 1900); // Discord takes 2000
		const alerts = servers.flatMap((list) => list.slice(0, 20));
		for (const kind of Object.keys(channels) as (keyof Channels)[]) {
			if (!channels[kind]) continue;
			for (let attempt = 0; ; attempt++) {
				try {
					await deliver(kind, channels[kind], text, alerts, resolved);
					break;
				} catch (e) {
					if (attempt === 3) {
						console.error(`${names[kind]} did not take the alert "${text}": ${message(e)}`);
						break;
					}
					await new Promise((r) => setTimeout(r, 2_000 * 4 ** attempt));
				}
			}
		}
	}

	async test(kind: keyof Channels, url: string) {
		const alert = { key: 'test', kind: 'offline', serverId: 0, serverName: 'Wyvern', message: 'test alert', severity: 'warn', since: Date.now(), dismissed: false } satisfies Alert;
		try {
			await deliver(kind, url, 'Wyvern: test alert. Alerts will arrive here.', [alert], false);
		} catch (e) {
			throw new ApiError('remote', `${names[kind]} did not accept the message: ${message(e)}`);
		}
	}
}

async function deliver(kind: keyof Channels, url: string, text: string, alerts: Alert[], resolved: boolean) {
	const json = { 'content-type': 'application/json' };
	// a server chooses the names of its units and disks, which Discord would turn into links and formatting
	const plain = text.replace(/[\\*_~`|[\]<>#]/g, '\\$&').replaceAll('://', ':\u200b//');
	const init: RequestInit =
		kind === 'discord'
			? { headers: json, body: JSON.stringify({ content: plain.slice(0, 2000), allowed_mentions: { parse: [] } }) }
			: kind === 'ntfy'
				? { headers: { title: 'Wyvern', priority: !resolved && alerts.some((a) => a.severity === 'crit') ? 'high' : 'default' }, body: text }
				: { headers: json, body: JSON.stringify({ text, resolved, alerts: alerts.map(({ dismissed: _, ...a }) => a) }) };
	const res = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), ...init });
	await res.body?.cancel();
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

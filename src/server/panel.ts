import { readFileSync } from 'node:fs';
import type { PanelEvent, ServerView } from '../shared/api.ts';
import { Certs, Tunnels } from './actions/network.ts';
import { Alerts } from './alerts.ts';
import { Audit } from './audit.ts';
import { Auth } from './auth.ts';
import type { Options } from './config.ts';
import { openVault } from './crypto.ts';
import { openDb, Settings } from './db.ts';
import { GitHub } from './github.ts';
import { History } from './history.ts';
import { Runs } from './runs.ts';
import { Engine } from './ssh/engine.ts';
import { Store } from './store.ts';

export const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** Every long-lived part of one running panel, wired together. */
export class Panel {
	readonly options: Options;
	readonly auth: Auth;
	readonly store: Store;
	readonly settings: Settings;
	readonly engine: Engine;
	readonly history: History;
	readonly tunnels: Tunnels;
	readonly certs: Certs;
	readonly runs: Runs;
	readonly audit: Audit;
	readonly alerts: Alerts;
	readonly github: GitHub;
	readonly #db;
	readonly #timers: NodeJS.Timeout[] = [];
	readonly #listeners = new Set<(e: PanelEvent) => void>();

	constructor(options: Options) {
		this.options = options;
		this.#db = openDb(options.dataDir);
		this.settings = new Settings(this.#db);
		const vault = openVault(options.dataDir, this.settings);
		const emit = (e: PanelEvent) => this.emit(e);
		this.auth = new Auth(this.#db, this.settings, vault, options.skipCode);
		this.store = new Store(this.#db, vault);
		this.engine = new Engine(this.store);
		this.history = new History(this.#db, this.engine);
		this.tunnels = new Tunnels(this.engine, () => emit({ type: 'tunnels', tunnels: this.tunnels.list() }));
		// a view is not free to build, and with no browser open nobody would read it
		const changed = (id: number) => this.#listeners.size && emit({ type: 'server', server: this.view(id) });
		this.certs = new Certs(this.engine, this.store, changed);
		this.runs = new Runs(this.engine, emit);
		this.audit = new Audit(this.#db, (entry) => emit({ type: 'audit', entry }));
		this.alerts = new Alerts({ db: this.#db, settings: this.settings, vault, engine: this.engine, store: this.store, certs: this.certs }, (alerts) =>
			emit({ type: 'alerts', alerts }),
		);
		this.github = new GitHub(this.settings, vault, options.github);
		this.engine.on('changed', (h) => changed(h.id));
		this.engine.on('sample', (h, sample) => emit({ type: 'sample', id: h.id, sample }));
		this.engine.on('removed', (id) => emit({ type: 'server-removed', id }));
	}

	start() {
		this.engine.start();
		const every = (ms: number, fn: () => void) => this.#timers.push(setInterval(fn, ms));
		every(5_000, () => this.alerts.evaluate());
		every(60_000, () => void this.certs.tick());
		every(3_600_000, () => {
			this.history.prune();
			this.auth.prune();
		});
	}
	stop() {
		this.#timers.forEach(clearInterval);
		this.github.cancel();
		this.tunnels.closeAll();
		this.engine.stop();
		this.#db.close();
	}

	subscribe(fn: (e: PanelEvent) => void): () => void {
		this.#listeners.add(fn);
		return () => this.#listeners.delete(fn);
	}
	emit(e: PanelEvent) {
		for (const fn of this.#listeners) fn(e);
	}

	view(id: number): ServerView {
		const s = this.store.server(id);
		const h = this.engine.get(id);
		const pinned = this.store.hostKey(id);
		return {
			id,
			name: s.name,
			host: s.host,
			port: s.port,
			user: s.user,
			jumpId: s.jumpId,
			tags: s.tags,
			auth: s.auth,
			publicKey: s.publicKey,
			state: h.state,
			detail: h.detail,
			since: h.since,
			hostKey: pinned && { type: pinned.type, fingerprint: pinned.fingerprint },
			offeredKey: h.offered && { type: h.offered.type, fingerprint: h.offered.fingerprint },
			caps: h.caps,
			sample: h.up ? h.sampler.last : null,
			spark: this.history.spark(id),
			failedUnits: h.failedUnits,
			updates: h.updates,
			rebootRequired: h.rebootRequired,
			certs: this.certs.of(id),
			sudoUntil: h.sudoUntil,
		};
	}
	views(): ServerView[] {
		return this.store.servers().map((s) => this.view(s.id));
	}
}

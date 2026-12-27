import { EventEmitter } from 'node:events';
import type { Sample } from '../../shared/api.ts';
import { ApiError } from '../errors.ts';
import type { Store } from '../store.ts';
import { Host, type HostDeps } from './host.ts';

interface Events {
	changed: [Host];
	sample: [Host, Sample];
	removed: [number];
}

/** All managed servers. Everything that touches a remote machine starts at `get(id)`. */
export class Engine extends EventEmitter<Events> {
	readonly #hosts = new Map<number, Host>();
	readonly #store: Store;
	readonly #deps: HostDeps;
	readonly #views = new Map<object, ReadonlySet<number>>();

	constructor(store: Store) {
		super();
		this.#store = store;
		this.#deps = {
			target: (id) => store.servers().find((s) => s.id === id) ?? null,
			privateKey: (id) => store.privateKey(id),
			pinned: (id) => store.hostKey(id),
			jump: (id) => this.get(id),
			changed: (h) => this.#hosts.get(h.id) === h && this.emit('changed', h),
			probed: (h, caps) => store.saveCaps(h.id, caps),
			sampled: (h, s) => this.emit('sample', h, s),
		};
	}

	start() {
		// all of them exist before any connects, because a jump host may come later in the list
		for (const h of this.#store.servers().map((s) => this.#create(s.id))) h.start();
	}
	stop() {
		for (const h of this.#hosts.values()) h.stop();
		this.#hosts.clear();
	}

	#create(id: number): Host {
		const host = new Host(id, this.#deps, this.#store.server(id).caps);
		this.#hosts.set(id, host);
		return host;
	}
	add(id: number): Host {
		const host = this.#create(id);
		host.start();
		return host;
	}
	get(id: number): Host {
		const host = this.#hosts.get(id);
		if (!host) throw new ApiError('not-found', 'No such server.');
		return host;
	}
	remove(id: number) {
		const host = this.get(id);
		this.#hosts.delete(id);
		host.stop();
		this.emit('removed', id);
	}
	all(): Host[] {
		return [...this.#hosts.values()];
	}
	forgetSudo() {
		for (const h of this.#hosts.values()) h.forgetSudo();
	}

	/** Which servers one browser tab shows. Shown servers are sampled every 5 s. */
	view(tab: object, ids: ReadonlySet<number> | null) {
		if (ids) this.#views.set(tab, ids);
		else this.#views.delete(tab);
		for (const h of this.#hosts.values()) h.sampler.viewed = [...this.#views.values()].some((v) => v.has(h.id));
	}
}

import { randomUUID } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import tls from 'node:tls';
import type { CertStatus, Listener, Tunnel } from '../../shared/api.ts';
import { each } from '../../shared/each.ts';
import { ApiError, message } from '../errors.ts';
import { listenersCmd, parseListeners } from '../parse/network.ts';
import type { Engine } from '../ssh/engine.ts';
import type { Host } from '../ssh/host.ts';
import type { Store } from '../store.ts';

/** Process names of other users only show up with root, which is used when it needs no prompt. */
export async function listListeners(h: Host): Promise<Listener[]> {
	await h.ready();
	return parseListeners(await h.ok(listenersCmd, { sudo: h.elevated }));
}

/** Ports on the panel's own loopback that lead to an address a server can reach. */
export class Tunnels {
	readonly #open = new Map<string, { info: Tunnel; server: Server; sockets: Set<Socket> }>();
	readonly #engine: Engine;
	readonly #changed: () => void;
	constructor(engine: Engine, changed: () => void) {
		this.#engine = engine;
		this.#changed = changed;
		engine.on('removed', (id) => {
			for (const t of [...this.#open.values()]) if (t.info.serverId === id) this.close(t.info.id);
		});
	}

	list(): Tunnel[] {
		return [...this.#open.values()].map((t) => t.info);
	}

	async open(serverId: number, host: string, port: number, localPort: number): Promise<Tunnel> {
		const remote = this.#engine.get(serverId);
		await remote.ready();
		const sockets = new Set<Socket>();
		const info: Tunnel = { id: randomUUID(), serverId, localPort, host, port, connections: 0, created: Date.now() };
		const server = createServer({ pauseOnConnect: true }, async (socket) => {
			sockets.add(socket);
			info.connections = sockets.size;
			this.#changed();
			socket.on('error', () => {});
			socket.on('close', () => {
				sockets.delete(socket);
				info.connections = sockets.size;
				if (this.#open.has(info.id)) this.#changed();
			});
			try {
				const ch = await remote.forward(host, port);
				if (socket.destroyed) return void ch.close();
				ch.on('error', () => socket.destroy());
				ch.on('close', () => socket.destroy());
				socket.on('close', () => ch.close());
				socket.pipe(ch).pipe(socket);
			} catch {
				socket.destroy();
			}
		});
		await new Promise<void>((resolve, reject) => {
			server.once('error', (e: NodeJS.ErrnoException) =>
				reject(new ApiError('conflict', e.code === 'EADDRINUSE' ? `Port ${localPort} is already in use on the panel's machine.` : e.message)),
			);
			server.listen(localPort, '127.0.0.1', resolve);
		});
		info.localPort = (server.address() as { port: number }).port;
		this.#open.set(info.id, { info, server, sockets });
		this.#changed();
		return info;
	}

	close(id: string) {
		const t = this.#open.get(id);
		if (!t) throw new ApiError('not-found', 'That tunnel is already closed.');
		this.#open.delete(id);
		t.server.close();
		for (const s of t.sockets) s.destroy();
		this.#changed();
	}
	closeAll() {
		for (const id of [...this.#open.keys()]) this.close(id);
	}
}

const HOURS_12 = 12 * 3_600_000;

/** Watches TLS certificates by connecting through each server, so private services work too. */
export class Certs {
	readonly #status = new Map<string, CertStatus>();
	readonly #checking = new Set<string>();
	readonly #engine: Engine;
	readonly #store: Store;
	readonly #changed: (serverId: number) => void;
	constructor(engine: Engine, store: Store, changed: (serverId: number) => void) {
		this.#engine = engine;
		this.#store = store;
		this.#changed = changed;
	}

	of(serverId: number): CertStatus[] {
		return this.#store
			.server(serverId)
			.certs.map((target) => this.#status.get(`${serverId} ${target}`) ?? { target, expires: null, issuer: null, error: null, checked: 0 });
	}

	async check(serverId: number, target: string) {
		const h = this.#engine.get(serverId);
		const [name, port] = target.split(':') as [string, string?];
		let status: CertStatus = { target, expires: null, issuer: null, error: null, checked: Date.now() };
		try {
			const cert = await peerCertificate(h, name, Number(port ?? 443));
			const issuer = cert.issuer?.O ?? cert.issuer?.CN;
			status = { ...status, expires: Date.parse(cert.valid_to), issuer: (Array.isArray(issuer) ? issuer[0] : issuer) ?? null };
		} catch (e) {
			status.error = message(e);
		}
		this.#status.set(`${serverId} ${target}`, status);
		this.#changed(serverId);
	}

	/** Called every minute; checks what is due on servers that are up. */
	async tick() {
		const due = this.#store.servers().flatMap((s) =>
			this.#engine.get(s.id).up
				? this.of(s.id)
						.filter((c) => Date.now() - c.checked > (c.error ? 600_000 : HOURS_12) && !this.#checking.has(`${s.id} ${c.target}`))
						.map((c) => [s.id, c.target] as const)
				: [],
		);
		// a round with many silent names outlasts the minute: the next one must leave these alone
		for (const [id, target] of due) this.#checking.add(`${id} ${target}`);
		await each(due, 5, ([id, target]) =>
			this.check(id, target)
				.catch(() => {})
				.finally(() => this.#checking.delete(`${id} ${target}`)),
		);
	}
}

/** The name is looked up on the server; what it serves there may differ from what we would see. */
async function peerCertificate(h: Host, name: string, port: number): Promise<tls.PeerCertificate> {
	const ch = await h.forward(name, port);
	return new Promise((resolve, reject) => {
		const socket = tls.connect({ socket: ch, servername: name, rejectUnauthorized: false }); // expired ones are the point
		const timer = setTimeout(() => socket.destroy(new Error('No TLS answer')), 10_000);
		socket.on('error', reject);
		socket.on('close', () => {
			clearTimeout(timer);
			ch.close();
			reject(new Error('No certificate'));
		});
		socket.on('secureConnect', () => {
			const cert = socket.getPeerCertificate();
			if (cert.valid_to) resolve(cert);
			socket.destroy();
		});
	});
}

import type { IncomingMessage } from 'node:http';
import type { Duplex, Readable } from 'node:stream';
import { parse } from 'hono/utils/cookie';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import type { PanelEvent, StreamControl, StreamStatus, ViewMessage } from '../../shared/api.ts';
import { containerShell } from '../actions/containers.ts';
import { followLog, type LogSource } from '../actions/logs.ts';
import type { Session } from '../auth.ts';
import { ApiError, toApiError } from '../errors.ts';
import * as input from '../input.ts';
import { type Panel, version } from '../panel.ts';
import { hangUp } from '../ssh/host.ts';
import { sh } from '../ssh/sh.ts';
import { cookieName } from './app.ts';
import { clientIp, guard } from './guard.ts';

const HIGH = 1024 * 1024;
const LOW = 256 * 1024;
const LOGGED_OUT = 4401;

const size = (v: unknown, max: number, otherwise: number) => {
	const n = Number(v);
	return Number.isInteger(n) && n > 0 && n <= max ? n : otherwise;
};

/** Nothing typed after this counts, even while the socket is still closing. */
function logOut(ws: WebSocket) {
	ws.removeAllListeners('message');
	ws.close(LOGGED_OUT, 'logged out');
}

/** Forwards a stream and stops reading from SSH while the browser is behind or has paused. */
function pump(stream: Readable, ws: WebSocket) {
	let behind = false;
	let held = false;
	const update = () => (behind || held ? stream.pause() : stream.resume());
	stream.on('data', (d: Buffer) => {
		if (ws.readyState !== WebSocket.OPEN) return;
		ws.send(d, () => {
			if (behind && ws.bufferedAmount < LOW) {
				behind = false;
				update();
			}
		});
		if (!behind && ws.bufferedAmount > HIGH) {
			behind = true;
			update();
		}
	});
	return (paused: boolean) => {
		held = paused;
		update();
	};
}

export class Sockets {
	readonly #wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
	readonly #sessions = new Map<WebSocket, string>();
	readonly #timer: NodeJS.Timeout;
	#panel: Panel;
	#last: { event: PanelEvent; text: string } | null = null;

	constructor(panel: Panel) {
		this.#panel = panel;
		const alive = new WeakSet<WebSocket>();
		this.#timer = setInterval(() => {
			for (const [ws, id] of this.#sessions) {
				if (!panel.auth.sessionById(id)) logOut(ws);
				else if (alive.has(ws)) {
					alive.delete(ws);
					ws.ping();
				} else ws.terminate();
			}
		}, 30_000);
		this.#wss.on('connection', (ws) => {
			alive.add(ws);
			ws.on('pong', () => alive.add(ws));
		});
	}

	/** Every open tab gets the same event, so it is turned into text once. */
	#text(event: PanelEvent): string {
		if (this.#last?.event !== event) this.#last = { event, text: JSON.stringify(event) };
		return this.#last.text;
	}

	closeSession(id: string) {
		for (const [ws, s] of this.#sessions) if (s === id) logOut(ws);
	}
	closeAll() {
		for (const ws of this.#sessions.keys()) logOut(ws);
	}
	stop() {
		clearInterval(this.#timer);
		for (const ws of this.#sessions.keys()) ws.terminate();
	}

	upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
		const { auth, options: o } = this.#panel;
		socket.on('error', () => socket.destroy());
		let session: Session;
		let url: URL;
		try {
			guard(req, o, true);
			const secure = o.tls !== null || o.publicUrl?.protocol === 'https:';
			const name = cookieName(secure);
			const found = auth.session(parse(req.headers.cookie ?? '', name)[name]);
			if (!found) throw new ApiError('unauthenticated', 'Log in first.');
			session = found;
			url = new URL(req.url ?? '/', 'http://panel');
			if (!/^\/ws\/(events|servers\/\d+\/(terminal|logs))$/.test(url.pathname)) throw new ApiError('not-found', 'Not found.');
		} catch (e) {
			const err = toApiError(e);
			socket.end(`HTTP/1.1 ${err.status} ${err.code}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`, () => socket.destroy());
			return;
		}
		const ip = clientIp(req, o.trustProxy);
		this.#wss.handleUpgrade(req, socket, head, (ws) => {
			this.#sessions.set(ws, session.id);
			ws.on('close', () => this.#sessions.delete(ws));
			ws.on('error', () => ws.terminate());
			this.#wss.emit('connection', ws, req);
			const [, , , id, kind] = url.pathname.split('/');
			if (!id) this.#events(ws);
			else void this.#stream(ws, Number(id), kind as 'terminal' | 'logs', url.searchParams, ip);
		});
	}

	#events(ws: WebSocket) {
		const p = this.#panel;
		ws.send(JSON.stringify({ type: 'hello', version, servers: p.views(), alerts: p.alerts.active(), tunnels: p.tunnels.list() }));
		const off = p.subscribe((e) => {
			if (ws.bufferedAmount > 8 * HIGH) return ws.terminate(); // it reconnects and starts from a fresh snapshot
			ws.send(this.#text(e));
		});
		ws.on('message', (data) => {
			const m = json<ViewMessage>(data);
			if (m?.type === 'view' && Array.isArray(m.ids)) p.engine.view(ws, new Set(m.ids));
		});
		ws.on('close', () => {
			off();
			p.engine.view(ws, null);
		});
	}

	async #stream(ws: WebSocket, id: number, kind: 'terminal' | 'logs', q: URLSearchParams, ip: string) {
		const p = this.#panel;
		const tell = (s: StreamStatus) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(s));
		// a resize can arrive while the channel is still opening
		let dims = { cols: size(q.get('cols'), 1000, 80), rows: size(q.get('rows'), 1000, 24) };
		let control = (m: StreamControl) => {
			if (m.type === 'resize') dims = { cols: size(m.cols, 1000, 80), rows: size(m.rows, 1000, 24) };
		};
		let write = (_: Buffer) => {};
		ws.on('message', (data, binary) => {
			if (binary) return write(data as Buffer);
			const m = json<StreamControl>(data);
			if (m) control(m);
		});
		try {
			const h = p.engine.get(id);
			let ch: Awaited<ReturnType<typeof followLog>>;
			if (kind === 'terminal') {
				const container = q.get('container');
				const tmux = q.get('tmux');
				if (tmux && !/^[\w-]{1,32}$/.test(tmux)) throw new ApiError('bad-request', 'Session names use letters, digits, _ and - only.');
				await h.ready();
				const cmd = container ? containerShell(h, input.containerId(container)) : tmux ? sh`tmux -u new-session -A -s ${tmux}` : undefined;
				ch = await h.shell(dims, cmd);
				p.audit.add({ serverId: id, serverName: h.target.name, action: 'terminal.open', detail: container ? `container ${container.slice(0, 12)}` : tmux ? `tmux ${tmux}` : '', ok: true, ip });
			} else {
				const src = logSource(q);
				ch = await followLog(h, src, size(q.get('lines'), 10_000, 500));
				if (src.kind === 'file' && (src.sudo || h.caps?.sudo === 'root')) p.audit.add({ serverId: id, serverName: h.target.name, action: 'file.read', detail: src.path, ok: true, ip });
			}
			ch.on('error', () => {});
			if (ws.readyState !== WebSocket.OPEN) return hangUp(ch);
			ws.on('close', () => hangUp(ch));
			tell({ type: 'open' });
			ch.on('close', (code?: number | null) => {
				tell({ type: 'exit', code: code ?? null });
				ws.close(1000);
			});
			const hold = pump(ch, ws);
			ch.stderr.resume();
			const opened = dims;
			control = (m) => {
				if (m.type === 'pause') hold(m.paused === true);
				else if (kind === 'terminal' && m.type === 'resize') ch.setWindow(size(m.rows, 1000, 24), size(m.cols, 1000, 80), 0, 0);
			};
			if (kind === 'terminal') {
				write = (d) => ch.write(d);
				if (opened.cols !== dims.cols || opened.rows !== dims.rows) ch.setWindow(dims.rows, dims.cols, 0, 0);
			}
		} catch (e) {
			tell({ type: 'error', ...toApiError(e).toJSON() });
			ws.close(1000);
		}
	}
}

function logSource(q: URLSearchParams): LogSource {
	const container = q.get('container');
	if (container) return { kind: 'container', id: input.containerId(container) };
	const path = q.get('path');
	if (path) return { kind: 'file', path: input.absolutePath(path), sudo: q.get('sudo') === '1' };
	const unit = q.get('unit');
	return { kind: 'journal', unit: unit ? input.unitName(unit) : null };
}

function json<T>(data: RawData): T | null {
	try {
		const v = JSON.parse(String(data));
		return typeof v === 'object' ? v : null;
	} catch {
		return null;
	}
}

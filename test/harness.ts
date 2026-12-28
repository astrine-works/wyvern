// A real panel in this process and real servers in containers.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { totp } from '../src/server/crypto.ts';
import { GITHUB, type GitHubApp } from '../src/server/config.ts';
import { type Running, startServer } from '../src/server/server.ts';
import type { ConnState, PanelEvent, ServerView, StreamStatus } from '../src/shared/api.ts';
import { installCommand } from '../src/shared/install.ts';
import { limits, systemdArgs } from './targets/run-args.ts';

export { sleep };
export const PASSWORD = 'correct horse battery';

export async function until<T>(what: string, fn: () => Promise<T | false | null | undefined> | T | false | null | undefined, timeout = 30_000): Promise<T> {
	const end = Date.now() + timeout;
	for (;;) {
		const v = await fn();
		if (v) return v;
		if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
		await sleep(100);
	}
}

/** For afterEach: what to call the picture of a test that failed, or null if it passed. Artifacts allow no colons. */
export const failure = (t: { name: string }) => ('passed' in t && t.passed === false ? `failed-${t.name.replace(/\W+/g, '-')}` : null);

export class ApiFailure extends Error {
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export class TestPanel {
	readonly dir = mkdtempSync(join(tmpdir(), 'wyvern-it-'));
	running!: Running;
	cookie = '';
	port = 0;
	secret = '';
	github: GitHubApp = GITHUB;

	async start() {
		this.running = await startServer({ host: '127.0.0.1', port: this.port, dataDir: this.dir, tls: null, trustProxy: false, publicUrl: null, skipCode: false, github: this.github });
		this.port = Number(new URL(this.running.url).port);
		return this;
	}
	/** The first-run flow, as the browser does it. */
	async setup() {
		const token = new URL(this.running.setupUrl!).hash.slice(1);
		this.secret = (await this.post<{ secret: string }>('/setup/begin', { token })).secret;
		await this.post('/setup/finish', { token, name: 'owner', password: PASSWORD, code: totp(this.secret, Math.floor(Date.now() / 30_000)) });
		return this;
	}
	async close() {
		await this.running.stop();
		rmSync(this.dir, { recursive: true, force: true });
	}

	get url() {
		return `http://localhost:${this.port}`;
	}
	async fetch(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) {
		const res = await fetch(`${this.url}${path}`, { method, headers: { origin: this.url, cookie: this.cookie, ...headers }, ...(body === undefined ? {} : { body }) });
		const set = res.headers.getSetCookie()[0];
		if (set) this.cookie = set.split(';')[0]!;
		return res;
	}
	async call<T>(method: string, path: string, body?: unknown): Promise<T> {
		const res = await this.fetch(method, `/api${path}`, body === undefined ? undefined : JSON.stringify(body), body === undefined ? {} : { 'content-type': 'application/json' });
		const json = await res.json();
		if (!res.ok) throw new ApiFailure(res.status, json.error, json.message);
		return json as T;
	}
	get = <T>(path: string) => this.call<T>('GET', path);
	post = <T = object>(path: string, body: unknown = {}) => this.call<T>('POST', path, body);
	put = <T = object>(path: string, body: unknown = {}) => this.call<T>('PUT', path, body);
	delete = <T = object>(path: string) => this.call<T>('DELETE', path);

	view = (id: number): ServerView => this.running.panel.view(id);
	state = (id: number, ...states: ConnState[]) => until(`server ${id} to be ${states.join(' or ')} (is ${this.view(id).state}: ${this.view(id).detail})`, () => states.includes(this.view(id).state));

	socket(path: string) {
		return new WebSocket(`ws://localhost:${this.port}${path}`, { headers: { origin: this.url, cookie: this.cookie } });
	}
	async events(on: (e: PanelEvent) => void) {
		const ws = this.socket('/ws/events');
		ws.on('message', (d) => on(JSON.parse(String(d)) as PanelEvent));
		await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
		return ws;
	}
	/** A terminal or log stream, with everything received so far as text. */
	stream(path: string) {
		const ws = this.socket(path);
		const s = { ws, text: '', bytes: 0, status: [] as StreamStatus[], type: (t: string) => ws.send(Buffer.from(t)), control: (m: object) => ws.send(JSON.stringify(m)) };
		ws.on('error', () => {});
		ws.on('message', (d, binary) => {
			if (!binary) return void s.status.push(JSON.parse(String(d)) as StreamStatus);
			s.bytes += (d as Buffer).length;
			if (s.text.length < 1e6) s.text += String(d);
		});
		return s;
	}

	/** Adds a server the way a user does: paste the command, compare the fingerprint, confirm. */
	async addServer(target: Target, user: string, extra: object = {}): Promise<number> {
		const s = await this.post<ServerView>('/servers', { name: `${target.name}-${user}`, host: '127.0.0.1', port: target.port, user, jumpId: null, tags: [], ...extra });
		const printed = target.as(user, installCommand(s.publicKey));
		const key = await this.post<{ fingerprint: string }>(`/servers/${s.id}/scan`);
		if (!printed.includes(key.fingerprint)) throw new Error(`the command printed ${printed}, the scan found ${key.fingerprint}`);
		await this.post(`/servers/${s.id}/host-key`, key);
		await this.state(s.id, 'online');
		return s.id;
	}
}

export class Target {
	readonly id: string;
	readonly name: string;
	/** Fixed, so it survives a restart of the container. */
	readonly port = 20_000 + Math.floor(Math.random() * 12_000);
	constructor(image: 'debian' | 'alpine' | 'web' | 'fleet', name: string = image, args: string[] = []) {
		const tag = `wyvern-test-${image}`;
		for (const i of image === 'web' ? ['debian', 'web'] : [image]) execFileSync('docker', ['build', '-q', '-t', `wyvern-test-${i}`, '-f', `test/targets/${i}.Dockerfile`, 'test/targets'], { stdio: ['ignore', 'ignore', 'pipe'] });
		this.name = name;
		this.id = execFileSync('docker', ['run', '-d', '--hostname', name, '-p', `127.0.0.1:${this.port}:22`, ...(image === 'alpine' || image === 'fleet' ? limits : systemdArgs), ...args, tag], { encoding: 'utf8' }).trim();
	}
	get running() {
		return execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', this.id], { encoding: 'utf8' }).trim() === 'true';
	}
	get ip() {
		return execFileSync('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', this.id], { encoding: 'utf8' }).trim();
	}
	docker(...args: string[]) {
		execFileSync('docker', args, { stdio: 'ignore' });
	}
	exec(cmd: string, user = 'root') {
		return execFileSync('docker', ['exec', '-u', user, this.id, 'sh', '-c', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	}
	/** With the user's own login shell and home, as if pasted into their session. */
	as(user: string, cmd: string) {
		const [home, shell] = this.exec(`awk -F: '$1 == "${user}" { print $6 " " $7 }' /etc/passwd`).trim().split(' ') as [string, string];
		return execFileSync('docker', ['exec', '-u', user, '-e', `HOME=${home}`, '-w', home, this.id, shell, '-c', cmd], { encoding: 'utf8' });
	}
	async booted() {
		const greets = () =>
			new Promise<boolean>((resolve) => {
				const c = connect(this.port, '127.0.0.1');
				c.on('data', (d) => (resolve(String(d).startsWith('SSH-')), c.destroy()));
				c.on('error', () => resolve(false));
				c.on('close', () => resolve(false));
			});
		await until(`${this.name} to accept SSH`, greets, 60_000);
		return this;
	}
	stop() {
		spawnSync('docker', ['rm', '-fv', this.id]);
	}
}

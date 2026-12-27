import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import ssh2, { type Client as SshClient, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import type { Caps, ConnState, HostKey, Sample } from '../../shared/api.ts';
import { Slots } from '../../shared/each.ts';
import { sha256 } from '../crypto.ts';
import { ApiError, message } from '../errors.ts';
import { parseProbe, probeCmd } from '../parse/probe.ts';
import { listUpdatesCmd, parseUpdates } from '../parse/updates.ts';
import { Sampler } from './sampler.ts';
import { type Cmd, inSh, sh } from './sh.ts';

const { Client, utils } = ssh2;

/** OpenSSH allows 10 sessions per connection by default. Two stay free for short commands. */
const SESSIONS = 8;
const MAX_LINKS = 6;
const LINK_IDLE = 60_000;
const SFTP_IDLE = 60_000;
const SUDO_TTL = 5 * 60_000;
const BACKOFF_MIN = 1_000;
const BACKOFF_MAX = 60_000;
/** Package managers are heavy, and servers often share one machine or one package mirror. */
const updateChecks = new Slots(8);

export interface PinnedKey extends HostKey {
	key: string; // base64 of the raw public key
}
export interface Target {
	id: number;
	name: string;
	host: string;
	port: number;
	user: string;
	jumpId: number | null;
}
/** What a host needs from the rest of the panel. */
export interface HostDeps {
	target(id: number): Target | null; // null once the server is removed
	privateKey(id: number): { key: string; passphrase?: string };
	pinned(id: number): PinnedKey | null;
	jump(id: number): Host;
	changed(host: Host): void;
	probed(host: Host, caps: Caps): void;
	sampled(host: Host, sample: Sample): void;
}

interface Link {
	client: SshClient;
	sessions: number;
	full: boolean;
	idle: NodeJS.Timeout | null;
}
export interface Result {
	code: number | null;
	bytes: Buffer;
	/** stdout as UTF-8 */
	readonly out: string;
	err: string;
}
export interface RunOptions {
	sudo?: boolean;
	stdin?: string | Buffer;
	timeout?: number;
	max?: number;
	signal?: AbortSignal;
	/** Keep the user's locale. Off by default so output parses the same everywhere. */
	locale?: boolean;
}

class DialError extends Error {
	readonly kind: 'auth' | 'hostkey' | 'net';
	readonly offered: PinnedKey | null;
	constructor(kind: 'auth' | 'hostkey' | 'net', text: string, offered: PinnedKey | null = null) {
		super(text);
		this.kind = kind;
		this.offered = offered;
	}
}

/**
 * Closes a channel nobody will read any more. ssh2 only reports 'close', which frees the session
 * slot, once everything received has been read, so what is left has to be drained.
 */
export function hangUp(ch: ClientChannel) {
	ch.on('error', () => {});
	// a listener, not just resume(): an iterator that detaches later would stop the flow again
	ch.on('data', () => {});
	ch.removeAllListeners('readable');
	ch.resume();
	ch.stderr.resume();
	ch.close();
}

export const fingerprint = (key: Buffer) => `SHA256:${Buffer.from(sha256(key), 'hex').toString('base64').replace(/=+$/, '')}`;

function describeKey(raw: Buffer): PinnedKey {
	const parsed = utils.parseKey(raw);
	const type = parsed instanceof Error ? 'unknown' : (Array.isArray(parsed) ? parsed[0]! : parsed).type;
	return { type, fingerprint: fingerprint(raw), key: raw.toString('base64') };
}

const friendly = (e: Error & { code?: string; level?: string }, t: Target): string => {
	switch (e.code) {
		case 'ECONNREFUSED':
			return `Connection refused at ${t.host}:${t.port}`;
		case 'ENOTFOUND':
		case 'EAI_AGAIN':
			return `Cannot resolve ${t.host}`;
		case 'EHOSTUNREACH':
		case 'ENETUNREACH':
			return `No route to ${t.host}`;
		case 'ETIMEDOUT':
			return `${t.host}:${t.port} did not answer`;
	}
	if (e.level === 'client-timeout') return `${t.host}:${t.port} did not answer`;
	return e.message;
};

/** ssh-rsa keys sign with SHA-2 on current servers. */
const algorithmsFor = (type: string) => (type === 'ssh-rsa' ? ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'] : [type]);

/** One managed server: its connections, state, health and remembered sudo password. */
export class Host {
	readonly id: number;
	state: ConnState = 'unverified';
	detail: string | null = null;
	since = Date.now();
	offered: PinnedKey | null = null;
	caps: Caps | null = null;
	failedUnits: string[] | null = null;
	updates: number | null = null;
	rebootRequired = false;
	readonly sampler: Sampler;

	readonly #deps: HostDeps;
	#target: Target;
	#links: Link[] = [];
	#growing: Promise<Link> | null = null;
	#epoch = 0; // bumped whenever earlier connection work must stop mattering
	#retry: NodeJS.Timeout | null = null;
	#backoff = BACKOFF_MIN;
	#stable: NodeJS.Timeout | null = null;
	#facts: NodeJS.Timeout | null = null;
	#sftp: Promise<SFTPWrapper> | null = null;
	#sftpIdle: NodeJS.Timeout | null = null;
	#sftpBusy = 0;
	#sudo: { password: string; until: number; timer: NodeJS.Timeout } | null = null;
	#sudoHolds = 0;
	#waiters = new Set<() => void>();

	constructor(id: number, deps: HostDeps, caps: Caps | null) {
		this.id = id;
		this.#deps = deps;
		this.#target = deps.target(id)!;
		this.caps = caps;
		this.sampler = new Sampler(this, (s) => deps.sampled(this, s));
	}

	/** Current settings. Work that ends after the server was removed still sees the last ones. */
	get target(): Target {
		return (this.#target = this.#deps.target(this.id) ?? this.#target);
	}
	get up() {
		return this.state === 'online' || this.state === 'degraded';
	}

	setState(state: ConnState, detail: string | null = null) {
		if (this.state === state && this.detail === detail) return;
		if (this.state !== state) this.since = Date.now();
		this.state = state;
		this.detail = detail;
		this.#deps.changed(this);
		for (const w of [...this.#waiters]) w();
	}

	// ---- connection lifecycle ----

	/** Connects, or does nothing useful until the host key is confirmed. */
	start(quiet = false) {
		this.#teardown();
		if (!this.#deps.pinned(this.id)) {
			this.setState('unverified');
			return;
		}
		if (!quiet) {
			this.#backoff = BACKOFF_MIN;
			this.setState('connecting');
		}
		void this.#connect(this.#epoch);
	}

	stop() {
		this.#teardown();
		this.forgetSudo();
	}

	#teardown() {
		this.#epoch++;
		if (this.#retry) clearTimeout(this.#retry);
		if (this.#stable) clearTimeout(this.#stable);
		if (this.#facts) clearInterval(this.#facts);
		this.#retry = this.#stable = this.#facts = null;
		this.sampler.stop();
		this.#dropSftp();
		const links = this.#links;
		this.#links = [];
		this.#growing = null;
		for (const l of links) {
			if (l.idle) clearTimeout(l.idle);
			l.client.destroy(); // end() would wait for an answer that a dead connection never gives
		}
	}

	async #connect(epoch: number) {
		let link: Link;
		try {
			link = await this.#dial();
		} catch (e) {
			if (epoch !== this.#epoch) return;
			const err = e as DialError;
			if (err.kind === 'hostkey') {
				this.offered = err.offered;
				this.setState('hostkey-changed', err.message);
			} else if (err.kind === 'auth') {
				this.setState('auth-failed', err.message); // no retry: repeated failures get the panel banned
			} else {
				this.setState('offline', err.message);
				this.#schedule();
			}
			return;
		}
		if (epoch !== this.#epoch) {
			link.client.destroy();
			return;
		}
		this.#links = [link];
		this.offered = null;
		this.#stable = setTimeout(() => (this.#backoff = BACKOFF_MIN), 30_000);
		try {
			await this.probe();
		} catch (e) {
			if (epoch !== this.#epoch) return;
			this.setState('degraded', `Could not inspect the server: ${message(e)}`);
		}
		if (epoch !== this.#epoch) return;
		if (this.state !== 'degraded') this.setState('online');
		this.sampler.start();
		void this.refreshFacts(true);
		let n = 0;
		this.#facts = setInterval(() => void this.refreshFacts(++n % 360 === 0), 60_000);
	}

	#schedule() {
		const wait = this.#backoff / 2 + Math.random() * (this.#backoff / 2);
		this.#backoff = Math.min(this.#backoff * 2, BACKOFF_MAX);
		this.#retry = setTimeout(() => this.start(true), wait);
	}

	#dropped(link: Link) {
		const at = this.#links.indexOf(link);
		if (at < 0) return;
		if (link.idle) clearTimeout(link.idle);
		if (at > 0) {
			this.#links.splice(at, 1);
			return;
		}
		this.#teardown();
		this.setState('offline', 'Connection lost');
		this.#schedule();
	}

	async #dial(login?: { password: string }): Promise<Link> {
		const t = this.target;
		const pinned = this.#deps.pinned(this.id);
		if (!pinned) throw new DialError('net', 'The host key is not confirmed yet');
		let refused: PinnedKey | null = null;
		const { key, passphrase } = login ? { key: undefined, passphrase: undefined } : this.#deps.privateKey(this.id);
		const client = await this.#open(t, {
			algorithms: { serverHostKey: { prepend: algorithmsFor(pinned.type), append: [], remove: [] } } as ConnectConfig['algorithms'],
			hostVerifier: (raw: Buffer) => {
				if (raw.toString('base64') === pinned.key) return true;
				refused = describeKey(raw);
				return false;
			},
			...(login ? { password: login.password, tryKeyboard: true } : { privateKey: key, passphrase }),
		}).catch((e: Error & { level?: string }) => {
			if (refused) throw new DialError('hostkey', 'The host key is not the one you confirmed', refused);
			if (e.level === 'client-authentication') {
				throw new DialError('auth', login ? `${t.user}@${t.host} did not accept that password` : `${t.user}@${t.host} did not accept the key`);
			}
			throw new DialError('net', friendly(e, t));
		});
		const link: Link = { client, sessions: 0, full: false, idle: null };
		client.on('close', () => this.#dropped(link));
		return link;
	}

	/** Resolves with a ready client. Afterwards errors only surface as 'close'. */
	async #open(t: Target, config: ConnectConfig): Promise<SshClient> {
		let sock: Duplex | undefined;
		if (t.jumpId !== null) {
			const jump = this.#deps.jump(t.jumpId);
			try {
				sock = await jump.forward(t.host, t.port);
			} catch (e) {
				throw new Error(`Jump host ${jump.target.name}: ${message(e)}`);
			}
		}
		const client = new Client().setMaxListeners(0); // one per channel being opened
		return new Promise<SshClient>((resolve, reject) => {
			let first: Error | null = null;
			client.on('error', (e) => {
				first ??= e;
				reject(e);
			});
			client.on('close', () => reject(first ?? new Error('The server closed the connection')));
			client.on('ready', () => resolve(client));
			if (config.tryKeyboard) client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => String(config.password))));
			client.connect({
				host: t.host,
				port: t.port,
				username: t.user,
				sock: sock as ConnectConfig['sock'],
				readyTimeout: 20_000,
				keepaliveInterval: 5_000, // a dead connection shows within 20 s
				keepaliveCountMax: 3,
				...config,
			});
		}).catch((e) => {
			client.destroy();
			sock?.destroy();
			throw e;
		});
	}

	/** Reads the host key and hangs up before authenticating. */
	async scan(): Promise<PinnedKey> {
		let seen: PinnedKey | null = null;
		try {
			const client = await this.#open(this.target, {
				hostVerifier: (raw: Buffer) => {
					seen = describeKey(raw);
					return false;
				},
			});
			client.end();
		} catch (e) {
			if (!seen) throw new ApiError('unreachable', friendly(e as Error, this.target));
		}
		return seen!;
	}

	/** Logs in once with a password to append the public key. The password is not kept. */
	async installKey(password: string, install: Cmd) {
		let link: Link;
		try {
			link = await this.#dial({ password });
		} catch (e) {
			throw new ApiError((e as DialError).kind === 'auth' ? 'forbidden' : 'unreachable', message(e));
		}
		try {
			const r = await this.#collect(await this.#session(link, (c, cb) => c.exec(inSh(install).toString(), cb)), {});
			if (r.code !== 0) throw new ApiError('remote', r.err.trim() || 'Could not write authorized_keys');
		} finally {
			link.client.end();
		}
	}

	/** Waits out a reconnect in progress; fails at once when there is nothing to wait for. */
	async ready(timeout = 15_000) {
		if (this.state === 'connecting') {
			await new Promise<void>((resolve) => {
				const done = () => {
					if (this.state === 'connecting') return;
					clearTimeout(timer);
					this.#waiters.delete(done);
					resolve();
				};
				const timer = setTimeout(() => {
					this.#waiters.delete(done);
					resolve();
				}, timeout);
				this.#waiters.add(done);
			});
		}
		if (!this.up) {
			const why = this.state === 'unverified' ? 'its host key is not confirmed' : (this.detail ?? this.state);
			throw new ApiError('unreachable', `${this.target.name} is not connected: ${why}`);
		}
	}

	// ---- channels ----

	async #pick(): Promise<Link> {
		const free = this.#links.find((l) => !l.full && l.sessions < SESSIONS);
		if (free) return free;
		if (!this.#links.length) throw new ApiError('unreachable', `${this.target.name} is not connected`);
		if (this.#links.length >= MAX_LINKS) throw new ApiError('conflict', `Too many open sessions on ${this.target.name}. Close a terminal or log first.`);
		const epoch = this.#epoch;
		this.#growing ??= this.#dial()
			.then((link) => {
				if (epoch !== this.#epoch) {
					link.client.end();
					throw new ApiError('unreachable', 'The connection was closed');
				}
				this.#links.push(link);
				return link;
			})
			.catch((e) => {
				throw e instanceof ApiError ? e : new ApiError('unreachable', `Could not open another connection to ${this.target.name}: ${message(e)}`);
			})
			.finally(() => (this.#growing = null));
		await this.#growing;
		return this.#pick();
	}

	#release(link: Link) {
		link.sessions--;
		link.full = false;
		if (link.sessions === 0 && this.#links.indexOf(link) > 0) {
			link.idle = setTimeout(() => {
				if (link.sessions) return;
				this.#links = this.#links.filter((l) => l !== link); // before it closes, or it could be picked again
				link.client.end();
			}, LINK_IDLE);
		}
	}

	async #session<T extends ClientChannel | SFTPWrapper>(
		link: Link,
		open: (client: SshClient, cb: (e: Error | undefined, ch: T) => void) => void,
	): Promise<T> {
		if (link.idle) clearTimeout(link.idle);
		link.idle = null;
		link.sessions++;
		try {
			const ch = await new Promise<T>((resolve, reject) => {
				const gone = () => reject(new ApiError('unreachable', 'The connection was closed'));
				link.client.once('close', gone);
				open(link.client, (e, c) => {
					link.client.off('close', gone);
					if (e) reject(e);
					else resolve(c);
				});
			});
			ch.once('close', () => this.#release(link));
			return ch;
		} catch (e) {
			this.#release(link);
			throw e;
		}
	}

	async #channel<T extends ClientChannel | SFTPWrapper>(open: (client: SshClient, cb: (e: Error | undefined, ch: T) => void) => void): Promise<T> {
		for (;;) {
			const link = await this.#pick();
			try {
				return await this.#session(link, open);
			} catch (e) {
				if (e instanceof ApiError) throw e;
				// the server allows fewer sessions than we assume: leave this connection and use another
				if (/open failure/i.test(message(e)) && link.sessions > 0) {
					link.full = true;
					continue;
				}
				throw new ApiError('unreachable', message(e));
			}
		}
	}

	/** A TCP stream to an address as seen from this server. Does not count against MaxSessions. */
	async forward(host: string, port: number): Promise<ClientChannel> {
		await this.ready();
		const link = this.#links[0];
		if (!link) throw new ApiError('unreachable', `${this.target.name} is not connected`);
		return new Promise((resolve, reject) => {
			const gone = () => reject(new ApiError('unreachable', 'The connection was closed'));
			link.client.once('close', gone);
			link.client.forwardOut('127.0.0.1', 0, host, port, (e, ch) => {
				link.client.off('close', gone);
				if (e) reject(new ApiError('unreachable', `${host}:${port} cannot be reached from ${this.target.name}`));
				else resolve(ch);
			});
		});
	}

	async shell(size: { cols: number; rows: number }, cmd?: Cmd): Promise<ClientChannel> {
		await this.ready();
		const pty = { ...size, width: 0, height: 0, term: 'xterm-256color', modes: {} };
		return this.#channel((c, cb) => (cmd ? c.exec(cmd.toString(), { pty }, cb) : c.shell(pty, cb)));
	}

	/**
	 * Starts a command. With `sudo`, resolves once it is really running as root.
	 * Callers must consume or resume() both stdout and stderr.
	 */
	async spawn(cmd: Cmd, opts: RunOptions = {}): Promise<ClientChannel> {
		await this.ready();
		const mode = this.caps?.sudo ?? 'none';
		if (!opts.sudo || mode === 'root') return this.#channel((c, cb) => c.exec(inSh(cmd, opts).toString(), cb));
		if (mode === 'none') throw new ApiError('unsupported', `This needs root. ${this.target.user} cannot use sudo on ${this.target.name}.`);
		const password = mode === 'password' ? this.#sudoPassword() : undefined;
		const mark = randomBytes(9).toString('hex');
		const inner = inSh(sh`echo ${`ok-${mark}`} >&2; ${cmd}`, opts);
		const line = password === undefined ? sh`sudo -n -- ${inner}` : sh`sudo -S -p ${`ask-${mark}`} -- ${inner}`;
		const ch = await this.#channel<ClientChannel>((c, cb) => c.exec(line.toString(), cb));
		await this.#elevate(ch, mark, password);
		return ch;
	}

	/**
	 * The password is written only after sudo asks for it, and callers write only after the
	 * command has started. Otherwise a cached or NOPASSWD sudo would skip the prompt and the
	 * password would become the first line of the command's input.
	 */
	#elevate(ch: ClientChannel, mark: string, password: string | undefined): Promise<void> {
		return new Promise((resolve, reject) => {
			let text = '';
			let asked = false;
			const settle = () => {
				clearTimeout(timer);
				ch.stderr.off('data', onData);
				ch.stderr.off('end', onEnd);
				ch.off('close', onEnd);
			};
			const fail = (e: Error) => {
				settle();
				hangUp(ch);
				reject(e);
			};
			const onData = (d: Buffer) => {
				text += d.toString('latin1');
				if (text.length > 65_536) return fail(new ApiError('remote', 'Sudo sent too much output.'));
				const ok = text.indexOf(`ok-${mark}\n`);
				if (ok >= 0) {
					settle();
					ch.stderr.pause();
					const rest = text.slice(ok + mark.length + 4);
					if (rest) ch.stderr.unshift(Buffer.from(rest, 'latin1'));
					resolve();
					return;
				}
				const prompts = text.split(`ask-${mark}`).length - 1;
				if (prompts > 1) {
					this.forgetSudo();
					fail(new ApiError('sudo-wrong', 'Sudo did not accept that password.'));
				} else if (prompts === 1 && !asked) {
					asked = true;
					ch.write(`${password}\n`);
				}
			};
			// stdout is left alone here: the command may already have written to it
			const onEnd = () => setImmediate(judge); // by then a lost connection is known as one
			const judge = () => {
				if (!this.up) return fail(new ApiError('unreachable', `The connection to ${this.target.name} was lost`));
				const why = Buffer.from(text.replaceAll(`ask-${mark}`, ''), 'latin1').toString('utf8').trim();
				if (password !== undefined) {
					this.forgetSudo();
					if (this.caps && /not in the sudoers|is not allowed to|I'm afraid I can't do that/i.test(why)) {
						// sudo only says so after a correct password
						this.caps = { ...this.caps, sudo: 'none' };
						this.#deps.probed(this, this.caps);
						this.#deps.changed(this);
						return fail(new ApiError('unsupported', `${this.target.user} may not use sudo on ${this.target.name}.`));
					}
					if (/incorrect password|sorry, try again/i.test(why)) return fail(new ApiError('sudo-wrong', 'Sudo did not accept that password.'));
				} else {
					void this.probe().catch(() => {}); // passwordless sudo was taken away: learn the new mode
				}
				fail(new ApiError('remote', why || 'Sudo failed.'));
			};
			const timer = setTimeout(() => fail(new ApiError('remote', 'Sudo did not answer in time.')), 20_000);
			ch.stderr.on('data', onData);
			ch.stderr.on('end', onEnd);
			ch.on('close', onEnd);
		});
	}

	async #collect(ch: ClientChannel, opts: RunOptions): Promise<Result> {
		const max = opts.max ?? 8 * 1024 * 1024;
		return new Promise((resolve, reject) => {
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			let size = 0;
			const fail = (e: Error) => {
				clearTimeout(timer);
				reject(e);
				hangUp(ch);
			};
			const take = (into: Buffer[]) => (d: Buffer) => {
				size += d.length;
				if (size > max) fail(new ApiError('remote', 'The server sent too much output.'));
				else into.push(d);
			};
			const timer = setTimeout(() => fail(new ApiError('remote', 'The command did not finish in time.')), opts.timeout ?? 30_000);
			const abort = () => fail(new ApiError('remote', 'Cancelled.'));
			opts.signal?.addEventListener('abort', abort, { once: true });
			ch.on('data', take(out));
			ch.stderr.on('data', take(err));
			ch.stderr.resume(); // paused after a sudo prompt
			ch.on('error', () => {});
			// 'close' repeats the exit code. 'exit' itself can fire before anyone listens.
			ch.on('close', (code?: number | null) => {
				clearTimeout(timer);
				opts.signal?.removeEventListener('abort', abort);
				if (code === undefined) reject(new ApiError('unreachable', `The connection to ${this.target.name} was lost`));
				else {
					const bytes = Buffer.concat(out);
					resolve({
						code,
						bytes,
						get out() {
							return bytes.toString('utf8');
						},
						err: Buffer.concat(err).toString('utf8'),
					});
				}
			});
			ch.end(opts.stdin);
		});
	}

	/** Runs to completion, whatever the exit code. */
	async run(cmd: Cmd, opts: RunOptions = {}): Promise<Result> {
		return this.#collect(await this.spawn(cmd, opts), opts);
	}
	/** Runs and returns stdout; a non-zero exit becomes an error carrying stderr. */
	async ok(cmd: Cmd, opts: RunOptions = {}): Promise<string> {
		const r = await this.run(cmd, opts);
		if (r.code !== 0) throw new ApiError('remote', (r.err.trim() || r.out.trim() || `Exit code ${r.code}`).slice(0, 2000));
		return r.out;
	}

	/** Runs `fn` with a shared SFTP session, which closes after a minute without use. */
	async sftp<T>(fn: (s: SFTPWrapper) => Promise<T>): Promise<T> {
		await this.ready();
		if (this.#sftpIdle) clearTimeout(this.#sftpIdle);
		const opened = (this.#sftp ??= this.#channel<SFTPWrapper>((c, cb) => c.sftp(cb)).then(
			(s) => {
				s.on('close', () => {
					if (this.#sftp === opened) this.#sftp = null;
				});
				s.on('error', () => {});
				return s;
			},
			(e) => {
				if (this.#sftp === opened) this.#sftp = null;
				throw e;
			},
		));
		this.#sftpBusy++;
		try {
			return await fn(await opened);
		} finally {
			if (--this.#sftpBusy === 0) this.#sftpIdle = setTimeout(() => this.#dropSftp(), SFTP_IDLE);
		}
	}
	#dropSftp() {
		if (this.#sftpIdle) clearTimeout(this.#sftpIdle);
		this.#sftpIdle = null;
		void this.#sftp?.then((s) => s.end()).catch(() => {});
		this.#sftp = null;
	}

	// ---- sudo ----

	/** Root is available right now, without asking anyone for a password. */
	get elevated() {
		const mode = this.caps?.sudo;
		return mode === 'root' || mode === 'nopasswd' || (mode === 'password' && this.#sudo !== null);
	}
	get sudoUntil() {
		return this.#sudo?.until ?? null;
	}
	#sudoPassword(): string {
		if (!this.#sudo) throw new ApiError('sudo-required', `Enter the sudo password for ${this.target.user} on ${this.target.name}.`);
		return this.#sudo.password;
	}
	/** Checks the password by using it, then remembers it in memory for five minutes. */
	async unlockSudo(password: string) {
		await this.ready();
		if (/[\n\r\0]/.test(password)) throw new ApiError('bad-request', 'That is not a valid password.');
		this.forgetSudo();
		const timer = setTimeout(() => this.#sudoHolds || this.forgetSudo(), SUDO_TTL);
		this.#sudo = { password, until: Date.now() + SUDO_TTL, timer };
		try {
			await this.ok(sh`true`, { sudo: true });
		} catch (e) {
			this.forgetSudo();
			throw e;
		}
		this.#deps.changed(this);
	}
	/** Keeps the password past its five minutes for a run that is waiting its turn. Call the result once. */
	holdSudo(): () => void {
		this.#sudoHolds++;
		return () => {
			if (--this.#sudoHolds === 0 && this.#sudo && this.#sudo.until <= Date.now()) this.forgetSudo();
		};
	}
	forgetSudo() {
		if (!this.#sudo) return;
		clearTimeout(this.#sudo.timer);
		this.#sudo = null;
		this.#deps.changed(this);
	}

	// ---- facts that change slowly ----

	async probe() {
		// up is false during the first probe, so this goes around ready()
		const r = await this.#collect(await this.#channel<ClientChannel>((c, cb) => c.exec(inSh(probeCmd).toString(), cb)), {});
		if (!r.out.includes('sudo=')) throw new ApiError('remote', r.err.trim().slice(0, 300) || 'unexpected answer');
		this.caps = parseProbe(r.out);
		this.#deps.probed(this, this.caps);
		this.#deps.changed(this);
	}

	async refreshFacts(withUpdates = false) {
		const before = JSON.stringify([this.failedUnits, this.updates, this.rebootRequired]);
		try {
			if (!this.caps) await this.probe();
			if (this.caps?.init === 'systemd') {
				const out = await this.ok(sh`systemctl list-units --failed --plain --no-legend --no-pager`);
				this.failedUnits = out.split('\n').flatMap((l) => l.trim().split(/\s+/)[0]?.slice(0, 256) || []).slice(0, 100);
			}
			if (withUpdates && this.caps?.pkg) {
				const { pkg } = this.caps;
				this.updates = parseUpdates(pkg, await updateChecks.use(() => this.ok(listUpdatesCmd[pkg], { timeout: 120_000 }))).length;
				const boot = await this.run(sh`[ -e /run/reboot-required ] || { [ -d /usr/lib/modules ] && [ -e /etc/arch-release ] && ! [ -d "/usr/lib/modules/$(uname -r)" ]; }`);
				this.rebootRequired = boot.code === 0;
			}
		} catch {
			return; // shown as unknown; the next round tries again
		}
		if (JSON.stringify([this.failedUnits, this.updates, this.rebootRequired]) !== before) this.#deps.changed(this);
	}
}

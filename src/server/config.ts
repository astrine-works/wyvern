import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface GitHubApp {
	web: string;
	api: string;
	ssh: string; // host name
	/** Of the OAuth app that people approve. It is public: the device flow has no secret. */
	clientId: string;
}
export const GITHUB: GitHubApp = { web: 'https://github.com', api: 'https://api.github.com', ssh: 'github.com', clientId: 'Ov23liPrwGZMT3lLeDeo' };

export interface Options {
	host: string;
	port: number;
	dataDir: string;
	tls: { cert: Buffer; key: Buffer } | null;
	trustProxy: boolean;
	/** Origin the browser uses. Only its Host is accepted, besides loopback names on a loopback bind. */
	publicUrl: URL | null;
	/** For testing: setup and login ask for no authenticator code. Only possible on a loopback bind. */
	skipCode: boolean;
	/** Tests put a stand-in here. */
	github: GitHubApp;
}

export interface Flags {
	host?: string;
	port?: string;
	'data-dir'?: string;
	'tls-cert'?: string;
	'tls-key'?: string;
	'trust-proxy'?: boolean;
	'public-url'?: string;
	'insecure-skip-code'?: boolean;
}

export const isLoopback = (host: string) => host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);

export class ConfigError extends Error {}

export function dataDir(flags: Flags, env = process.env): string {
	const dir = flags['data-dir'] ?? env.WYVERN_DATA_DIR ?? join(env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'wyvern');
	const path = resolve(dir);
	mkdirSync(path, { recursive: true, mode: 0o700 });
	return path;
}

export function options(flags: Flags, env = process.env): Options {
	const host = flags.host ?? env.WYVERN_HOST ?? '127.0.0.1';
	const port = Number(flags.port ?? env.WYVERN_PORT ?? 7340);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('--port must be a number from 0 to 65535');

	const cert = flags['tls-cert'] ?? env.WYVERN_TLS_CERT;
	const key = flags['tls-key'] ?? env.WYVERN_TLS_KEY;
	if (!cert !== !key) throw new ConfigError('--tls-cert and --tls-key go together');
	const trustProxy = flags['trust-proxy'] ?? env.WYVERN_TRUST_PROXY === '1';
	if (!isLoopback(host) && !cert && !trustProxy) {
		throw new ConfigError(
			`Refusing to listen on ${host} without encryption.\n` +
				'Pass --tls-cert and --tls-key, or --trust-proxy when a reverse proxy in front handles HTTPS.',
		);
	}

	const url = flags['public-url'] ?? env.WYVERN_PUBLIC_URL;
	let publicUrl: URL | null = null;
	if (url) {
		try {
			publicUrl = new URL(url);
		} catch {
			throw new ConfigError('--public-url must be a full URL such as https://panel.example.com');
		}
		if (publicUrl.protocol !== 'https:' && !isLoopback(publicUrl.hostname)) throw new ConfigError('--public-url must start with https://');
	} else if (!isLoopback(host) || trustProxy) {
		throw new ConfigError('Pass --public-url with the address you open in the browser, such as https://panel.example.com');
	}

	const skipCode = flags['insecure-skip-code'] ?? false;
	if (skipCode && (!isLoopback(host) || trustProxy || (publicUrl && !isLoopback(publicUrl.hostname)))) {
		throw new ConfigError('--insecure-skip-code is for testing on your own machine. It does not work with --trust-proxy, or with a --host or --public-url that others can reach.');
	}

	const read = (path: string) => {
		try {
			return readFileSync(path);
		} catch (e) {
			throw new ConfigError(`Cannot read ${path}: ${(e as Error).message}`);
		}
	};
	return {
		host,
		port,
		dataDir: dataDir(flags, env),
		tls: cert && key ? { cert: read(cert), key: read(key) } : null,
		trustProxy,
		publicUrl,
		skipCode,
		github: GITHUB,
	};
}

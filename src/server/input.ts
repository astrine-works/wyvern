import { isIP } from 'node:net';
import type { AlertKind, ContainerAction, NewServer, NewSite, ServiceAction, Signal, WebKind } from '../shared/api.ts';
import { ApiError } from './errors.ts';

/** Reads one JSON object from a request, naming the field in every complaint. */
export class Input {
	readonly #body: Record<string, unknown>;
	constructor(body: unknown) {
		if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ApiError('bad-request', 'Expected a JSON object.');
		this.#body = body as Record<string, unknown>;
	}
	has(key: string) {
		return this.#body[key] !== undefined && this.#body[key] !== null;
	}
	text(key: string, opts: { max?: number; min?: number; label?: string } = {}): string {
		const v = this.#body[key];
		const label = opts.label ?? key;
		if (typeof v !== 'string') throw new ApiError('bad-request', `${label} is missing.`);
		if (v.length < (opts.min ?? 1)) throw new ApiError('bad-request', opts.min && opts.min > 1 ? `${label} needs at least ${opts.min} characters.` : `${label} is missing.`);
		if (v.length > (opts.max ?? 255)) throw new ApiError('bad-request', `${label} is too long.`);
		if (v.includes('\0')) throw new ApiError('bad-request', `${label} contains a NUL character.`);
		return v;
	}
	int(key: string, min: number, max: number, label = key): number {
		const v = this.#body[key];
		if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ApiError('bad-request', `${label} must be a whole number from ${min} to ${max}.`);
		return v;
	}
	bool(key: string): boolean {
		return this.#body[key] === true;
	}
	oneOf<T extends string>(key: string, values: readonly T[], label = key): T {
		const v = this.#body[key];
		if (!values.includes(v as T)) throw new ApiError('bad-request', `${label} must be one of ${values.join(', ')}.`);
		return v as T;
	}
	list(key: string, max: number): unknown[] {
		const v = this.#body[key];
		if (!Array.isArray(v) || v.length > max) throw new ApiError('bad-request', `${key} must be a list of at most ${max}.`);
		return v;
	}
}

const hostname = /^(?=.{1,253}$)[A-Za-z0-9_]([A-Za-z0-9_-]{0,62})(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,62}))*\.?$/;
export function address(v: string, label = 'Address'): string {
	const t = v.trim();
	if (!hostname.test(t) && !isIP(t.replace(/%[\w.-]+$/, ''))) throw new ApiError('bad-request', `${label} must be a host name or IP address.`);
	return t;
}

const tag = /^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,31}$/u;
export function newServer(i: Input): Omit<NewServer, 'privateKey' | 'passphrase' | 'configAlias'> {
	const name = i.text('name', { max: 64, label: 'Name' }).trim();
	if (!name || /[\p{Cc}\p{Cf}]/u.test(name)) throw new ApiError('bad-request', 'Name contains characters that cannot be shown.');
	const user = i.text('user', { max: 64, label: 'User' }).trim();
	if (!/^[A-Za-z0-9_][A-Za-z0-9_.@\\-]*\$?$/.test(user)) throw new ApiError('bad-request', 'User is not a valid account name.');
	const tags = i.list('tags', 20).map((t) => {
		if (typeof t !== 'string' || !tag.test(t)) throw new ApiError('bad-request', 'Tags use letters, digits and _ . : - only.');
		return t.toLowerCase();
	});
	return {
		name,
		host: address(i.text('host', { label: 'Address' })),
		port: i.int('port', 1, 65535, 'Port'),
		user,
		jumpId: i.has('jumpId') ? i.int('jumpId', 1, Number.MAX_SAFE_INTEGER) : null,
		tags: [...new Set(tags)].sort(),
	};
}

export function unitName(v: string): string {
	if (!/^[A-Za-z0-9:_.@\\][A-Za-z0-9:_.@\\-]{0,250}\.(service|timer|socket|path|target|mount|slice|scope)$/.test(v)) throw new ApiError('bad-request', 'That is not a unit name.');
	return v;
}
export function containerId(v: unknown): string {
	if (typeof v !== 'string' || !/^[0-9a-f]{12,64}$/.test(v)) throw new ApiError('bad-request', 'That is not a container ID.');
	return v;
}
export function absolutePath(v: string | undefined): string {
	if (!v?.startsWith('/') || v.includes('\0') || v.length > 4096) throw new ApiError('bad-request', 'Path must be absolute.');
	const parts: string[] = [];
	for (const p of v.split('/')) {
		if (p === '..') parts.pop();
		else if (p && p !== '.') parts.push(p);
	}
	return `/${parts.join('/')}`;
}
/** The rules of git check-ref-format, so that a name can neither be an option nor a range. */
export function branchName(v: string): string {
	const bad = /^[-/.]|[\s~^:?*[\\\p{Cc}]|\.\.|@\{|\/\/|\/\.|[/.]$|\.lock(\/|$)|^@$/u;
	if (bad.test(v)) throw new ApiError('bad-request', 'That is not a branch name.');
	return v;
}
/** Only transports that talk to a server. Git has others that run commands. */
export function cloneUrl(v: string): string {
	const url = v.trim();
	// a password would be on a command line that every account of the server can read
	if (/^(https?|git):.*@/i.test(url)) throw new ApiError('bad-request', 'Leave the name and password out of the URL. For a private repo, use the GitHub tab or an SSH address.');
	if (!/^((https?|git):\/\/[\w[][^\s@]*|ssh:\/\/(\w[\w.-]*@)?[\w[][^\s@]*|\w[\w.-]*@\w[\w.-]*:[^\s-][^\s]*)$/.test(url)) throw new ApiError('bad-request', 'Enter a URL such as https://github.com/owner/name or git@github.com:owner/name.git');
	return url;
}
export function repoSlug(owner: string | undefined, name: string | undefined): string {
	if (!/^[A-Za-z0-9_][\w-]{0,99}$/.test(owner ?? '') || !/^[\w.-]{1,100}$/.test(name ?? '') || /^\.+$/.test(name!)) throw new ApiError('bad-request', 'That is not a GitHub repo.');
	return `${owner}/${name}`;
}
export function source(v: string): string {
	const [ip, bits, ...rest] = v.trim().split('/') as [string, string?];
	const family = isIP(ip);
	const good = family && !rest.length && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128)));
	if (!good) throw new ApiError('bad-request', 'Source must be an IP address or a network such as 10.0.0.0/8.');
	return v.trim();
}
export function httpUrl(v: string): string {
	if (!v) return '';
	try {
		const u = new URL(v);
		if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
	} catch {}
	throw new ApiError('bad-request', 'Enter a full URL that starts with https://');
}

/** These end up in a config file, so nothing with a meaning there gets through. */
export function newSite(i: Input): NewSite {
	const names = [...new Set(i.text('names', { max: 2000, label: 'Domain' }).toLowerCase().split(/[\s,]+/).filter(Boolean))];
	if (!names.length || !names.every((n) => hostname.test(n.replace(/^\*\./, '')) && !n.endsWith('.'))) throw new ApiError('bad-request', 'Enter domains such as example.com www.example.com.');
	const type = i.oneOf('type', ['folder', 'proxy'] as const);
	const text = i.text('target', { max: 1024, label: type === 'folder' ? 'Folder' : 'Address' }).trim();
	if (type === 'folder') {
		const target = absolutePath(text);
		if (target === '/' || !/^[\w./@+-]+$/.test(target)) throw new ApiError('bad-request', 'Folder must be an absolute path with only letters, digits and . _ - + @');
		return { names, type, target };
	}
	const m = /^(https?):\/\/(\[[0-9a-f:]+\]|[\w.-]+)(?::(\d{1,5}))?\/?$/i.exec(/^\d+$/.test(text) ? `http://127.0.0.1:${text}` : text.includes('://') ? text : `http://${text}`);
	if (!m || Number(m[3] ?? 80) > 65535) throw new ApiError('bad-request', 'Enter where the app listens, such as 3000 or http://127.0.0.1:3000');
	return { names, type, target: `${m[1]!.toLowerCase()}://${m[2]}${m[3] ? `:${m[3]}` : ''}` };
}
export function email(v: string): string {
	if (!/^[^\s@"'<>-][^\s@"'<>]*@[^\s@"'<>]+\.[^\s@"'<>]+$/.test(v)) throw new ApiError('bad-request', 'That is not an email address.');
	return v;
}

export const webOffers = ['nginx', 'caddy', 'apache'] as const satisfies WebKind[];
export const webKinds = ['nginx', 'openresty', 'caddy', 'apache'] as const satisfies WebKind[];
export const serviceActions = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'] as const satisfies ServiceAction[];
export const containerActions = ['start', 'stop', 'restart', 'pause', 'unpause', 'remove'] as const satisfies ContainerAction[];
export const signals = ['TERM', 'KILL', 'HUP', 'INT', 'STOP', 'CONT', 'USR1', 'USR2'] as const satisfies Signal[];
export const alertKinds = ['offline', 'disk', 'memory', 'load', 'unit', 'cert'] as const satisfies AlertKind[];

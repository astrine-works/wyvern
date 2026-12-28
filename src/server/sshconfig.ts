import { createHmac } from 'node:crypto';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { SshConfigEntry } from '../shared/api.ts';
import { ApiError } from './errors.ts';
import { importKey, type KeyPair } from './store.ts';

interface Block {
	patterns: string[];
	options: [string, string][];
}

/** Host blocks in file order. Match blocks depend on runtime conditions and are skipped. */
export function parseConfig(text: string, include: (pattern: string) => string[] = () => [], depth = 0): Block[] {
	const blocks: Block[] = [{ patterns: ['*'], options: [] }];
	for (const raw of text.split('\n')) {
		const m = /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)(.+?)\s*$/.exec(raw);
		if (!m) continue;
		const key = m[1]!.toLowerCase();
		const value = m[2]!.replace(/^"(.*)"$/, '$1');
		if (key === 'host') blocks.push({ patterns: value.split(/\s+/), options: [] });
		else if (key === 'match') blocks.push({ patterns: [], options: [] });
		else if (key === 'include' && depth < 8) {
			const { patterns } = blocks.at(-1)!;
			for (const file of value.split(/\s+/).flatMap(include)) blocks.push(...parseConfig(file, include, depth + 1));
			blocks.push({ patterns, options: [] });
		} else blocks.at(-1)!.options.push([key, value]);
	}
	return blocks;
}

function matches(patterns: string[], alias: string): boolean {
	let hit = false;
	for (const p of patterns) {
		const negated = p.startsWith('!');
		const re = new RegExp(`^${(negated ? p.slice(1) : p).replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`, 'i');
		if (!re.test(alias)) continue;
		if (negated) return false;
		hit = true;
	}
	return hit;
}

/** Every alias without wildcards, with the first value of each option winning, as in ssh. */
export function resolveConfig(blocks: Block[], home: string): Omit<SshConfigEntry, 'keyUsable' | 'exists'>[] {
	const aliases = [...new Set(blocks.flatMap((b) => b.patterns).filter((p) => !/[*?!]/.test(p)))];
	return aliases.map((alias) => {
		const own = blocks.filter((b) => matches(b.patterns, alias));
		const get = (key: string) => own.flatMap((b) => b.options).find(([k]) => k === key)?.[1] ?? null;
		const host = (get('hostname') ?? alias).replaceAll('%h', alias);
		const user = get('user');
		const identity = get('identityfile');
		const jump = get('proxyjump');
		return {
			alias,
			host,
			port: Number(get('port')) || 22,
			user,
			identityFile: identity && identity !== 'none' ? identity.replace(/^~(?=\/)/, home).replaceAll('%d', home).replaceAll('%h', host).replaceAll('%r', user ?? '') : null,
			proxyJump: jump && jump !== 'none' ? jump : null,
		};
	});
}

/** The panel user's own ~/.ssh/config. Key files are read here and never sent to the browser. */
export function readSshConfig(known: (host: string, port: number, user: string | null) => boolean, home = homedir()): SshConfigEntry[] {
	const dir = join(home, '.ssh');
	const file = join(dir, 'config');
	if (!existsSync(file)) return [];
	const include = (p: string) =>
		globSync(isAbsolute(p) ? p : p.startsWith('~/') ? join(home, p.slice(2)) : join(dir, p))
			.sort()
			.flatMap((f) => {
				try {
					return [readFileSync(f, 'utf8')];
				} catch {
					return [];
				}
			});
	return resolveConfig(parseConfig(readFileSync(file, 'utf8'), include), home).map((e) => {
		let keyUsable = false;
		try {
			keyUsable = e.identityFile !== null && importKey(readFileSync(e.identityFile, 'utf8')) !== null;
		} catch {}
		return { ...e, keyUsable, exists: known(e.host, e.port, e.user) };
	});
}

/** Whether a known_hosts file lists this key for this address. */
export function inKnownHosts(text: string, host: string, port: number, key: string): boolean {
	const name = port === 22 ? host.toLowerCase() : `[${host.toLowerCase()}]:${port}`;
	return text.split('\n').some((line) => {
		const [names, , listed] = line.trim().split(/\s+/); // lines with a marker such as @revoked never match
		if (listed !== key) return false;
		const [, scheme, salt, hash] = names!.split('|');
		if (scheme === '1') return createHmac('sha1', Buffer.from(salt ?? '', 'base64')).update(name).digest('base64') === hash;
		return names!.toLowerCase().split(',').includes(name);
	});
}
/** Whether the panel's user has already confirmed this key with ssh. */
export function knownHost(host: string, port: number, key: string): boolean {
	try {
		return inKnownHosts(readFileSync(join(homedir(), '.ssh', 'known_hosts'), 'utf8'), host, port, key);
	} catch {
		return false;
	}
}

export function configKey(alias: string): KeyPair {
	const entry = readSshConfig(() => false).find((e) => e.alias === alias);
	if (!entry?.identityFile || !entry.keyUsable) throw new ApiError('bad-request', `~/.ssh/config has no usable key for ${alias}.`);
	return importKey(readFileSync(entry.identityFile, 'utf8'));
}

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError } from './config.ts';
import type { Settings } from './db.ts';

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sameText = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** AES-256-GCM. The label is authenticated, so a sealed value cannot be moved to another row or field. */
export class Vault {
	readonly #key: Buffer;
	constructor(key: Buffer) {
		this.#key = key;
	}
	seal(text: string, label: string): string {
		const iv = randomBytes(12);
		const c = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(Buffer.from(label));
		const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
		return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
	}
	open(sealed: string, label: string): string {
		const b = Buffer.from(sealed, 'base64');
		const d = createDecipheriv('aes-256-gcm', this.#key, b.subarray(0, 12), { authTagLength: 16 });
		d.setAAD(Buffer.from(label)).setAuthTag(b.subarray(12, 28));
		return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
	}
}

function parseKey(text: string): Buffer | null {
	const t = text.trim();
	const key = /^[0-9a-f]{64}$/i.test(t) ? Buffer.from(t, 'hex') : Buffer.from(t, 'base64');
	return key.length === 32 ? key : null;
}

export function openVault(dir: string, settings: Settings, env = process.env): Vault {
	const file = join(dir, 'master.key');
	const check = settings.get('key-check');
	let key: Buffer | null;
	if (env.WYVERN_MASTER_KEY) {
		key = parseKey(env.WYVERN_MASTER_KEY);
		if (!key) throw new ConfigError('WYVERN_MASTER_KEY must be 32 bytes, as hex or base64. Generate one with: openssl rand -hex 32');
	} else if (existsSync(file)) {
		key = parseKey(readFileSync(file, 'utf8'));
		if (!key) throw new ConfigError(`${file} is damaged. Restore it from a backup.`);
		// copied back from a backup, it often has lost its mode
		if (statSync(file).mode & 0o077) {
			try {
				chmodSync(file, 0o600);
			} catch {
				console.warn(`Other accounts on this machine may be able to read ${file}, and Wyvern is not allowed to change that. Run: chmod 600 ${file}`);
			}
		}
	} else {
		if (check) throw new ConfigError(`The master key is missing. Restore ${file} or set WYVERN_MASTER_KEY.`);
		key = randomBytes(32);
		writeFileSync(file, `${key.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
	}
	const vault = new Vault(key);
	if (check) {
		try {
			vault.open(check, 'key-check');
		} catch {
			throw new ConfigError('The master key does not match this database.');
		}
	} else {
		settings.set('key-check', vault.seal('ok', 'key-check'));
	}
	return vault;
}

const cost = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const derive = (password: string, salt: Buffer) =>
	new Promise<Buffer>((res, rej) => scrypt(password.normalize('NFKC'), salt, 32, cost, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(password: string): Promise<string> {
	const salt = randomBytes(16);
	return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}
export async function checkPassword(password: string, stored: string): Promise<boolean> {
	const [salt, hash] = stored.split(':').map((s) => Buffer.from(s, 'base64')) as [Buffer, Buffer];
	return timingSafeEqual(await derive(password, salt), hash);
}

// RFC 6238 with the defaults every authenticator app assumes: SHA-1, 6 digits, 30 s.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(data: Buffer): string {
	let bits = 0;
	let value = 0;
	let out = '';
	for (const byte of data) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			out += alphabet[(value >>> bits) & 31];
		}
		value &= (1 << bits) - 1;
	}
	if (bits) out += alphabet[(value << (5 - bits)) & 31];
	return out;
}
export function fromBase32(text: string): Buffer {
	const out: number[] = [];
	let bits = 0;
	let value = 0;
	for (const ch of text) {
		value = (value << 5) | alphabet.indexOf(ch);
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			out.push((value >>> bits) & 255);
			value &= (1 << bits) - 1;
		}
	}
	return Buffer.from(out);
}
export function totp(secret: string, step: number): string {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest();
	const at = mac[19]! & 15;
	return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** The matching time step, or null. Steps at or before `after` are refused so a code works once. */
export function checkTotp(secret: string, code: string, after: number, now = Date.now()): number | null {
	const step = Math.floor(now / 30_000);
	for (const s of [step, step - 1, step + 1]) {
		if (s > after && sameText(totp(secret, s), code)) return s;
	}
	return null;
}

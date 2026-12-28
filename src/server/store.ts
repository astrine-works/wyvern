import ssh2 from 'ssh2';
import type { Caps, NewServer, Repo, Snippet } from '../shared/api.ts';
import type { Vault } from './crypto.ts';
import type { Db } from './db.ts';
import { ApiError } from './errors.ts';
import type { PinnedKey, Target } from './ssh/host.ts';

const { utils } = ssh2;

export interface ServerRow extends Target {
	tags: string[];
	caps: Caps | null;
	certs: string[]; // names to check, the results live in memory
	auth: 'generated' | 'imported';
	publicKey: string;
}
export interface KeyPair {
	kind: 'generated' | 'imported';
	publicKey: string;
	privateKey: string;
	passphrase?: string;
}

export function generateKey(): KeyPair {
	const k = utils.generateKeyPairSync('ed25519', { comment: 'wyvern' });
	return { kind: 'generated', publicKey: k.public, privateKey: k.private };
}
export function importKey(privateKey: string, passphrase?: string): KeyPair {
	const text = `${privateKey.trim()}\n`;
	const parsed = utils.parseKey(text, passphrase);
	if (parsed instanceof Error) {
		throw new ApiError('bad-request', /passphrase|decrypt|integrity/i.test(parsed.message) ? 'This key needs its passphrase, or the passphrase is wrong.' : 'This is not a private key Wyvern can read.');
	}
	const key = Array.isArray(parsed) ? parsed[0]! : parsed;
	if (!key.isPrivateKey()) throw new ApiError('bad-request', 'This is a public key. Paste the private key.');
	return {
		kind: 'imported',
		publicKey: `${key.type} ${key.getPublicSSH().toString('base64')} wyvern`,
		privateKey: text,
		...(passphrase ? { passphrase } : {}),
	};
}

const select = `SELECT s.*, c.kind, c.public_key FROM servers s JOIN credentials c ON c.server_id = s.id`;

export class Store {
	readonly #db: Db;
	readonly #vault: Vault;
	#cache = new Map<number, ServerRow>();
	// read for every server that is shown or connected to
	readonly #hostKey;
	readonly #privateKey;

	constructor(db: Db, vault: Vault) {
		this.#db = db;
		this.#vault = vault;
		this.#hostKey = db.prepare('SELECT type, key, fingerprint FROM host_keys WHERE server_id = ?');
		this.#privateKey = db.prepare('SELECT private_key FROM credentials WHERE server_id = ?');
		this.#load();
	}

	#load() {
		this.#cache = new Map(
			(this.#db.prepare(`${select} ORDER BY s.name`).all() as Record<string, unknown>[]).map((r) => {
				const row: ServerRow = {
					id: r.id as number,
					name: r.name as string,
					host: r.host as string,
					port: r.port as number,
					user: r.user as string,
					jumpId: r.jump_id as number | null,
					tags: JSON.parse(r.tags as string),
					caps: r.caps ? JSON.parse(r.caps as string) : null,
					certs: JSON.parse(r.certs as string),
					auth: r.kind as ServerRow['auth'],
					publicKey: r.public_key as string,
				};
				return [row.id, row];
			}),
		);
	}

	servers(): ServerRow[] {
		return [...this.#cache.values()];
	}
	find(id: number): ServerRow | null {
		return this.#cache.get(id) ?? null;
	}
	server(id: number): ServerRow {
		const s = this.#cache.get(id);
		if (!s) throw new ApiError('not-found', 'No such server.');
		return s;
	}

	#checkName(name: string, except?: number) {
		if (this.servers().some((s) => s.id !== except && s.name.toLowerCase() === name.toLowerCase())) {
			throw new ApiError('conflict', `There is already a server named ${name}.`);
		}
	}
	/** A jump host must exist and must not lead back here. */
	#checkJump(jumpId: number | null, id?: number) {
		for (let at = jumpId; at !== null; at = this.server(at).jumpId) {
			if (at === id) throw new ApiError('bad-request', 'These jump hosts form a loop.');
		}
	}

	add(s: Omit<NewServer, 'privateKey' | 'passphrase' | 'configAlias'>, key: KeyPair): number {
		this.#checkName(s.name);
		this.#checkJump(s.jumpId);
		this.#db.exec('BEGIN IMMEDIATE');
		try {
			const id = Number(
				this.#db
					.prepare('INSERT INTO servers (name, host, port, user, jump_id, tags, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
					.run(s.name, s.host, s.port, s.user, s.jumpId, JSON.stringify(s.tags), Date.now()).lastInsertRowid,
			);
			this.#db
				.prepare('INSERT INTO credentials VALUES (?, ?, ?, ?)')
				.run(id, key.kind, key.publicKey, this.#vault.seal(JSON.stringify({ key: key.privateKey, passphrase: key.passphrase }), `credential:${id}`));
			this.#db.exec('COMMIT');
			this.#load();
			return id;
		} catch (e) {
			this.#db.exec('ROLLBACK');
			throw e;
		}
	}

	update(id: number, s: Omit<NewServer, 'privateKey' | 'passphrase' | 'configAlias'>) {
		this.#checkName(s.name, id);
		this.#checkJump(s.jumpId, id);
		this.#db
			.prepare('UPDATE servers SET name = ?, host = ?, port = ?, user = ?, jump_id = ?, tags = ? WHERE id = ?')
			.run(s.name, s.host, s.port, s.user, s.jumpId, JSON.stringify(s.tags), id);
		this.#load();
	}

	remove(id: number) {
		const through = this.servers().filter((s) => s.jumpId === id);
		if (through.length) throw new ApiError('conflict', `${through.map((s) => s.name).join(', ')} connects through this server. Change that first.`);
		this.#db.prepare('DELETE FROM servers WHERE id = ?').run(id);
		this.#load();
	}

	saveCaps(id: number, caps: Caps) {
		const s = this.#cache.get(id);
		if (!s) return;
		s.caps = caps;
		this.#db.prepare('UPDATE servers SET caps = ? WHERE id = ?').run(JSON.stringify(caps), id);
	}
	saveCerts(id: number, certs: string[]) {
		this.server(id).certs = certs;
		this.#db.prepare('UPDATE servers SET certs = ? WHERE id = ?').run(JSON.stringify(certs), id);
	}

	privateKey(id: number): { key: string; passphrase?: string } {
		const row = this.#privateKey.get(id) as { private_key: string };
		return JSON.parse(this.#vault.open(row.private_key, `credential:${id}`));
	}
	hostKey(id: number): PinnedKey | null {
		return (this.#hostKey.get(id) as PinnedKey | undefined) ?? null;
	}
	pin(id: number, k: PinnedKey) {
		this.#db
			.prepare(
				`INSERT INTO host_keys VALUES (?, ?, ?, ?, ?) ON CONFLICT (server_id) DO UPDATE
				SET type = excluded.type, key = excluded.key, fingerprint = excluded.fingerprint, confirmed = excluded.confirmed`,
			)
			.run(id, k.type, k.key, k.fingerprint, Date.now());
	}

	repos(): Repo[] {
		return (this.#db.prepare('SELECT * FROM repos ORDER BY path').all() as { server_id: number; path: string; deploy: string; deploy_sudo: number }[]).map((r) => ({
			serverId: r.server_id,
			path: r.path,
			deploy: r.deploy,
			deploySudo: r.deploy_sudo === 1,
		}));
	}
	repo(serverId: number, path: string): Repo {
		const r = this.repos().find((x) => x.serverId === serverId && x.path === path);
		if (!r) throw new ApiError('not-found', 'That repo is not in Wyvern. Add it first.');
		return r;
	}
	addRepo(serverId: number, path: string) {
		this.#db.prepare('INSERT OR IGNORE INTO repos (server_id, path) VALUES (?, ?)').run(serverId, path);
	}
	saveDeploy(r: Repo) {
		this.#db.prepare('UPDATE repos SET deploy = ?, deploy_sudo = ? WHERE server_id = ? AND path = ?').run(r.deploy, Number(r.deploySudo), r.serverId, r.path);
	}
	removeRepo(serverId: number, path: string) {
		this.#db.prepare('DELETE FROM repos WHERE server_id = ? AND path = ?').run(serverId, path);
	}

	snippets(): Snippet[] {
		return (this.#db.prepare('SELECT * FROM snippets ORDER BY name').all() as { id: number; name: string; script: string; sudo: number }[]).map((s) => ({
			...s,
			sudo: s.sudo === 1,
		}));
	}
	saveSnippet(s: Omit<Snippet, 'id'>, id?: number) {
		const clash = this.#db.prepare('SELECT id FROM snippets WHERE name = ?').get(s.name) as { id: number } | undefined;
		if (clash && clash.id !== id) throw new ApiError('conflict', `There is already a snippet named ${s.name}.`);
		if (id === undefined) this.#db.prepare('INSERT INTO snippets (name, script, sudo) VALUES (?, ?, ?)').run(s.name, s.script, Number(s.sudo));
		else this.#db.prepare('UPDATE snippets SET name = ?, script = ?, sudo = ? WHERE id = ?').run(s.name, s.script, Number(s.sudo), id);
	}
	removeSnippet(id: number) {
		this.#db.prepare('DELETE FROM snippets WHERE id = ?').run(id);
	}
}

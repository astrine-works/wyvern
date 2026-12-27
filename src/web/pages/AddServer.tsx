import { type FormEvent, useState } from 'react';
import type { NewServer, NewServers, Refusal, ServerView, SshConfigEntry } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { navigate } from '../lib/router.tsx';
import { parseServerList } from '../lib/serverList.ts';
import { getState, useStore } from '../lib/store.ts';
import { Field, toast } from '../ui/dialogs.tsx';
import { PasswordInput, Select } from '../ui/inputs.tsx';
import { Section, Tabs } from '../ui/ui.tsx';

export function readServer(d: FormData): NewServer {
	const text = (k: string) => String(d.get(k) ?? '').trim();
	return {
		name: text('name') || text('host'),
		host: text('host'),
		port: Number(text('port') || 22),
		user: text('user'),
		jumpId: text('jump') ? Number(text('jump')) : null,
		tags: text('tags').split(/[\s,]+/).filter(Boolean),
	};
}

export function ServerFields({ server }: { server?: ServerView }) {
	const others = useStore((s) => s.servers).filter((s) => s.id !== server?.id);
	return (
		<>
			<div className="grid grid-cols-[minmax(0,1fr)_84px] gap-3">
				<Field label="Address">
					<input name="host" className="input" defaultValue={server?.host} placeholder="203.0.113.7 or web-1.example.com" required autoFocus autoCapitalize="off" spellCheck={false} />
				</Field>
				<Field label="Port">
					<input name="port" className="input" type="number" min={1} max={65535} defaultValue={server?.port ?? 22} required />
				</Field>
			</div>
			<Field label="User" hint="A normal account that can use sudo is safer than root.">
				<input name="user" className="input" defaultValue={server?.user} required autoCapitalize="off" spellCheck={false} />
			</Field>
			<Field label="Name" hint={server ? undefined : 'Leave empty to use the address.'}>
				<input name="name" className="input" defaultValue={server?.name} maxLength={64} required={!!server} />
			</Field>
			<Field label="Tags" hint="Separated by spaces. Run commands and alerts can target a tag.">
				<input name="tags" className="input" defaultValue={server?.tags.join(' ')} placeholder="web production" />
			</Field>
			{others.length > 0 && <JumpField server={server} />}
		</>
	);
}
function JumpField({ server }: { server?: ServerView }) {
	const others = useStore((s) => s.servers).filter((s) => s.id !== server?.id);
	return (
		<Field label="Connect through">
			<Select name="jump" defaultValue={String(server?.jumpId ?? '')} options={[['', 'Directly'], ...others.map((s) => [String(s.id), s.name] as const)]} />
		</Field>
	);
}
const OwnKey = () => (
	<>
		<Field label="Private key">
			<textarea name="key" className="input font-mono text-xs" rows={6} required spellCheck={false} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" />
		</Field>
		<Field label="Passphrase" hint="Only if the key has one.">
			<PasswordInput name="passphrase" autoComplete="off" />
		</Field>
	</>
);

export function AddServer() {
	const [mode, setMode] = useState<'one' | 'many' | 'config'>('one');
	return (
		<div className="mx-auto max-w-130 p-4">
			<div className="mb-4 flex items-center">
				<h1 className="text-lg font-semibold">{mode === 'one' ? 'Add a server' : 'Add servers'}</h1>
				<div className="ml-auto">
					<Tabs label="Source" value={mode} onChange={setMode} options={[['one', 'One'], ['many', 'Many'], ['config', 'From ~/.ssh/config']]} />
				</div>
			</div>
			{mode === 'one' ? <One /> : mode === 'many' ? <Many /> : <FromConfig />}
		</div>
	);
}

function One() {
	const [key, setKey] = useState<'generate' | 'import'>('generate');
	const [busy, setBusy] = useState(false);
	const submit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const d = new FormData(e.currentTarget);
		const body = readServer(d);
		if (key === 'import') {
			body.privateKey = String(d.get('key'));
			if (d.get('passphrase')) body.passphrase = String(d.get('passphrase'));
		}
		setBusy(true);
		const s = await attempt(() => api.post<ServerView>('/servers', body));
		setBusy(false);
		if (s) navigate(`/servers/${s.id}`);
	};
	return (
		<form onSubmit={submit} className="panel flex flex-col gap-3 p-4">
			<ServerFields />
			<div className="flex items-center gap-3">
				<span className="font-medium">SSH key</span>
				<Tabs label="SSH key" value={key} onChange={setKey} options={[['generate', 'Create one for this server'], ['import', 'Use my own']]} />
			</div>
			{key === 'import' && <OwnKey />}
			<button type="submit" className="btn btn-primary mt-1 self-start" disabled={busy}>
				Continue
			</button>
		</form>
	);
}

const keyKinds = [['each', 'A new key for each server'], ['shared', 'One new key for all of them'], ['import', 'My own key']] as const;

function Many() {
	const existing = useStore((s) => s.servers);
	const [text, setText] = useState('');
	const [key, setKey] = useState<(typeof keyKinds)[number][0]>('each');
	const [busy, setBusy] = useState(false);
	const { servers, problems } = parseServerList(text);
	const added = servers.filter((s) => !existing.some((e) => e.host === s.host && e.port === s.port));
	const nameless = added.some((s) => s.user === null);
	const submit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const d = new FormData(e.currentTarget);
		const read = (k: string) => String(d.get(k) ?? '').trim();
		const tags = read('tags').split(/[\s,]+/).filter(Boolean);
		const body: NewServers = {
			servers: added.map((s) => ({ ...s, user: s.user ?? read('user'), jumpId: read('jump') ? Number(read('jump')) : null, tags: [...s.tags, ...tags] })),
			...(key === 'import' ? { privateKey: String(d.get('key')), ...(d.get('passphrase') ? { passphrase: String(d.get('passphrase')) } : {}) } : { sharedKey: key === 'shared' }),
		};
		setBusy(true);
		const refused = await attempt(() => api.post<Refusal[]>('/servers/bulk', body));
		setBusy(false);
		if (!refused) return;
		if (refused.length) toast(`${plural(refused.length, 'server')} not added. ${refused.slice(0, 3).map((r) => r.message).join(' ')}`, 'error');
		if (refused.length < added.length) navigate('/servers/connect');
	};
	return (
		<form onSubmit={submit} className="panel flex flex-col gap-3 p-4">
			<Field label="Servers" hint="One per line: an address, or a name and an address. User, port and #tags are optional. CSV and Ansible inventories work too.">
				<textarea className="input font-mono text-xs" rows={10} value={text} onChange={(e) => setText(e.target.value)} required autoFocus spellCheck={false} placeholder={'web-1 203.0.113.7 #web\nweb-2 root@203.0.113.8:2222 #web\ndb.example.com'} />
			</Field>
			{text.trim() && (
				<div role="status" className="flex flex-col gap-1">
					<p>
						Found {plural(added.length, 'new server')}
						{servers.length > added.length && <span className="text-muted">, {servers.length - added.length} already in Wyvern</span>}
					</p>
					{problems.length > 0 && (
						<p className="text-warn">
							{plural(problems.length, 'line')} not understood: {problems.slice(0, 3).join('; ')}
							{problems.length > 3 && ` and ${problems.length - 3} more`}
						</p>
					)}
				</div>
			)}
			{nameless && (
				<Field label="User" hint="For the servers that do not name one.">
					<input name="user" className="input" required autoCapitalize="off" spellCheck={false} />
				</Field>
			)}
			<Field label="Tags for all of them">
				<input name="tags" className="input" placeholder="production" />
			</Field>
			{existing.length > 0 && <JumpField />}
			<Field label="SSH key" hint={key === 'each' ? 'Safest. Wyvern installs them with a password in the next step.' : key === 'shared' ? 'Then the same command works on every server.' : 'It must already be able to log in to all of them.'}>
				<Select value={key} onChange={setKey} options={keyKinds} />
			</Field>
			{key === 'import' && <OwnKey />}
			<button type="submit" className="btn btn-primary mt-1 self-start" disabled={busy || !added.length}>
				Add {added.length ? plural(added.length, 'server') : 'servers'}
			</button>
		</form>
	);
}

function FromConfig() {
	const load = useLoad<SshConfigEntry[]>('/ssh-config');
	const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const entries = load.data ?? [];
	const toggle = (alias: string) => {
		const next = new Set(chosen);
		if (!next.delete(alias)) next.add(alias);
		setChosen(next);
	};
	const add = async () => {
		setBusy(true);
		let left = entries.filter((e) => chosen.has(e.alias));
		let added = 0;
		while (left.length) {
			// a jump host has to exist before the servers behind it
			const next = left.find((e) => !left.some((j) => j.alias === e.proxyJump)) ?? left[0]!;
			left = left.filter((e) => e !== next);
			const jump = next.proxyJump && getState().servers.find((s) => s.name === next.proxyJump || s.host === next.proxyJump);
			if (next.proxyJump && !jump) {
				toast(`${next.alias} connects through ${next.proxyJump}. Add that server first.`, 'error');
				continue;
			}
			const body: NewServer = {
				name: next.alias,
				host: next.host,
				port: next.port,
				user: next.user ?? 'root',
				jumpId: jump ? jump.id : null,
				tags: [],
				...(next.keyUsable ? { configAlias: next.alias } : {}),
			};
			if (await attempt(() => api.post<ServerView>('/servers', body))) added++;
		}
		setBusy(false);
		if (added) navigate('/servers/connect');
	};
	return (
		<Section title="Hosts on the panel's machine">
			{load.error && <p className="p-4 text-crit">{load.error.message}</p>}
			{load.data && !entries.length && <p className="p-4 text-muted">~/.ssh/config is empty or missing on the machine that runs Wyvern.</p>}
			{entries.length > 0 && (
				<>
					<label className="flex items-center gap-3 border-b border-line px-3 py-2">
						<input type="checkbox" disabled={busy} checked={entries.every((e) => e.exists || chosen.has(e.alias))} onChange={(e) => setChosen(new Set(e.target.checked ? entries.filter((x) => !x.exists).map((x) => x.alias) : []))} /> All
					</label>
					<ul className="py-1">
						{entries.map((e) => (
							<li key={e.alias}>
								<label className={`flex items-center gap-3 px-3 py-1.5 ${e.exists ? 'text-muted' : 'hover:bg-raised'}`}>
									<input type="checkbox" disabled={e.exists || busy} checked={chosen.has(e.alias)} onChange={() => toggle(e.alias)} />
									<span className="font-medium">{e.alias}</span>
									<span className="truncate text-muted">
										{e.user ?? 'root'}@{e.host}
										{e.port !== 22 && `:${e.port}`}
									</span>
									<span className="ml-auto shrink-0 text-xs text-muted">{e.exists ? 'Added' : e.keyUsable ? 'Uses your key' : 'Gets a new key'}</span>
								</label>
							</li>
						))}
					</ul>
					<div className="border-t border-line p-3">
						<button type="button" className="btn btn-primary" disabled={!chosen.size || busy} onClick={add}>
							Add {chosen.size || ''} {chosen.size === 1 ? 'server' : 'servers'}
						</button>
					</div>
				</>
			)}
		</Section>
	);
}

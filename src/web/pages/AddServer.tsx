import { type FormEvent, useState } from 'react';
import type { NewServer, ServerView, SshConfigEntry } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { navigate } from '../lib/router.tsx';
import { getState, useStore } from '../lib/store.ts';
import { Field, toast } from '../ui/dialogs.tsx';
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
			{others.length > 0 && (
				<Field label="Connect through">
					<select name="jump" className="input" defaultValue={server?.jumpId ?? ''}>
						<option value="">Directly</option>
						{others.map((s) => (
							<option key={s.id} value={s.id}>
								{s.name}
							</option>
						))}
					</select>
				</Field>
			)}
		</>
	);
}

export function AddServer() {
	const [mode, setMode] = useState<'one' | 'config'>('one');
	return (
		<div className="mx-auto max-w-130 p-4">
			<div className="mb-4 flex items-center">
				<h1 className="text-lg font-semibold">Add a server</h1>
				<div className="ml-auto">
					<Tabs label="Source" value={mode} onChange={setMode} options={[['one', 'One server'], ['config', 'From ~/.ssh/config']]} />
				</div>
			</div>
			{mode === 'one' ? <One /> : <FromConfig />}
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
			{key === 'import' && (
				<>
					<Field label="Private key">
						<textarea name="key" className="input font-mono text-xs" rows={6} required spellCheck={false} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" />
					</Field>
					<Field label="Passphrase" hint="Only if the key has one.">
						<input name="passphrase" type="password" className="input" autoComplete="off" />
					</Field>
				</>
			)}
			<button type="submit" className="btn btn-primary mt-1 self-start" disabled={busy}>
				Continue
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
		if (added) navigate('/servers');
	};
	return (
		<Section title="Hosts on the panel's machine">
			{load.error && <p className="p-4 text-crit">{load.error.message}</p>}
			{load.data && !entries.length && <p className="p-4 text-muted">~/.ssh/config is empty or missing on the machine that runs Wyvern.</p>}
			{entries.length > 0 && (
				<>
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

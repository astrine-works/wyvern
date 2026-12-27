import { Download, Pencil, Plus, RotateCw, SquareTerminal, Tags, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import type { NewServer, Run, ServerView } from '../../shared/api.ts';
import { each } from '../../shared/each.ts';
import { api, attempt } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { Link, navigate } from '../lib/router.tsx';
import { getState, matchesServer, useStore } from '../lib/store.ts';
import { askSudoFor, confirm, DialogForm, Field, showDialog, toast } from '../ui/dialogs.tsx';
import { SearchInput } from '../ui/inputs.tsx';
import { Empty, rowKeys, StateLine, Tag } from '../ui/ui.tsx';
import { readServer, ServerFields } from './AddServer.tsx';
import { needsConnecting } from './ConnectAll.tsx';

export async function editServer(s: ServerView) {
	await showDialog((close) => (
		<DialogForm
			title={`Edit ${s.name}`}
			submit="Save"
			onCancel={() => close()}
			onSubmit={async (d) => {
				await api.put(`/servers/${s.id}`, readServer(d));
				close();
			}}
		>
			<ServerFields server={s} />
		</DialogForm>
	));
}
export async function removeServer(s: ServerView): Promise<boolean> {
	const sure = await confirm({
		title: `Remove ${s.name}?`,
		body: 'Wyvern forgets this server, its key and its metrics. The public key stays in authorized_keys on the server until you delete it there.',
		action: 'Remove',
		danger: true,
	});
	return sure && (await attempt(() => api.delete(`/servers/${s.id}`), `Removed ${s.name}`)) !== undefined;
}

// ---- many at once ----

/** Does the same to each server and says how it went. */
async function forEach(servers: ServerView[], done: string, fn: (s: ServerView) => Promise<unknown>, atOnce = 10) {
	const failed: string[] = [];
	await each(servers, atOnce, async (s) => {
		try {
			await fn(s);
		} catch (e) {
			failed.push(`${s.name}: ${(e as Error).message}`);
		}
	});
	const ok = servers.length - failed.length;
	if (ok) toast(`${done} ${plural(ok, 'server')}`);
	if (failed.length) toast(`${failed.slice(0, 5).join('\n')}${failed.length > 5 ? `\nand ${failed.length - 5} more` : ''}`, 'error');
}

export async function updateServers(ids: number[]) {
	const ready = await askSudoFor(ids);
	if (!ready?.length) return;
	const run = await attempt(() => api.post<Run>('/fleet/updates', { serverIds: ready }));
	if (run) navigate(`/run?run=${run.id}`);
}
async function rebootServers(servers: ServerView[]) {
	const sure = await confirm({
		title: `Reboot ${plural(servers.length, 'server')}?`,
		body: `Everything on them stops until they are back: ${servers.map((s) => s.name).join(', ')}`,
		action: 'Reboot',
		danger: true,
		type: `reboot ${servers.length}`,
	});
	const ready = sure ? await askSudoFor(servers.map((s) => s.id)) : undefined;
	if (ready?.length) await forEach(servers.filter((s) => ready.includes(s.id)), 'Rebooting', (s) => api.post(`/servers/${s.id}/power`, { action: 'reboot', confirm: s.name }));
}
async function tagServers(servers: ServerView[]) {
	const present = [...new Set(servers.flatMap((s) => s.tags))].sort();
	const change = await showDialog<{ add: string[]; drop: string[] }>((close) => (
		<DialogForm
			title={`Tags of ${plural(servers.length, 'server')}`}
			submit="Save"
			onCancel={() => close()}
			onSubmit={(d) => close({ add: String(d.get('add')).split(/[\s,]+/).filter(Boolean), drop: d.getAll('drop').map(String) })}
		>
			<Field label="Add">
				<input name="add" className="input" placeholder="web production" autoFocus />
			</Field>
			{present.length > 0 && (
				<fieldset>
					<legend className="mb-1 font-medium">Remove</legend>
					<div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-auto">
						{present.map((t) => (
							<label key={t} className="flex items-center gap-2">
								<input type="checkbox" name="drop" value={t} /> {t}
							</label>
						))}
					</div>
				</fieldset>
			)}
		</DialogForm>
	));
	if (!change || (!change.add.length && !change.drop.length)) return;
	await forEach(servers, 'Changed the tags of', ({ id, name, host, port, user, jumpId, tags }) =>
		api.put(`/servers/${id}`, { name, host, port, user, jumpId, tags: [...tags.filter((t) => !change.drop.includes(t)), ...change.add] } satisfies NewServer),
	);
}
async function removeServers(servers: ServerView[]) {
	const sure = await confirm({
		title: `Remove ${plural(servers.length, 'server')}?`,
		body: `Wyvern forgets them, their keys and their metrics: ${servers.map((s) => s.name).join(', ')}`,
		action: 'Remove',
		danger: true,
		type: `remove ${servers.length}`,
	});
	if (!sure) return;
	// a jump host can only go after the servers behind it
	const depth = (s: ServerView | undefined): number => (s?.jumpId ? 1 + depth(getState().servers.find((j) => j.id === s.jumpId)) : 0);
	await forEach(servers.toSorted((a, b) => depth(b) - depth(a)), 'Removed', (s) => api.delete(`/servers/${s.id}`), 1);
}

export function Servers() {
	const servers = useStore((s) => s.servers);
	const [query, setQuery] = useState('');
	const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
	const shown = servers.filter((s) => matchesServer(s, query));
	const chosen = shown.filter((s) => ticked.has(s.id)); // never act on what the filter hides
	const waiting = servers.filter(needsConnecting).length;
	const toggle = (id: number) => {
		const next = new Set(ticked);
		if (!next.delete(id)) next.add(id);
		setTicked(next);
	};
	const ids = chosen.map((s) => s.id);
	return (
		<div className="p-3">
			<div className="mb-3 flex flex-wrap items-center gap-2 px-1">
				<h1 className="mr-2 text-base font-semibold">Servers</h1>
				{servers.length > 0 && <SearchInput label="Filter by name, address, tag or state" className="max-w-80" value={query} onChange={setQuery} />}
				<div className="ml-auto flex gap-2">
					{waiting > 1 && (
						<Link href="/servers/connect" className="btn">
							Connect {plural(waiting, 'server')}
						</Link>
					)}
					<Link href="/servers/new" className="btn btn-primary">
						<Plus size={14} /> Add servers
					</Link>
				</div>
			</div>
			{chosen.length > 0 && (
				<div role="group" aria-label="With the selected servers" className="enter panel sticky top-0 z-2 mb-3 flex flex-wrap items-center gap-1 px-3 py-1.5">
					<span className="mr-2 font-medium" role="status">
						{chosen.length} selected
					</span>
					<button type="button" className="btn btn-ghost" onClick={() => navigate(`/run?servers=${ids.join()}`)}>
						<SquareTerminal size={13} /> Run a command
					</button>
					<button type="button" className="btn btn-ghost" onClick={() => updateServers(ids)}>
						<Download size={13} /> Update packages
					</button>
					<button type="button" className="btn btn-ghost" onClick={() => tagServers(chosen)}>
						<Tags size={13} /> Tags
					</button>
					<button type="button" className="btn btn-ghost" onClick={() => rebootServers(chosen)}>
						<RotateCw size={13} /> Reboot
					</button>
					<button type="button" className="btn btn-ghost" onClick={() => removeServers(chosen)}>
						<Trash2 size={13} /> Remove
					</button>
					<button type="button" className="btn btn-ghost btn-icon ml-auto" aria-label="Clear the selection" onClick={() => setTicked(new Set())}>
						<X size={13} />
					</button>
				</div>
			)}
			<div className="panel overflow-x-auto">
				<table className="grid-table" onKeyDown={rowKeys}>
					<thead>
						<tr>
							<th>
								<input
									type="checkbox"
									aria-label="Select all"
									checked={shown.length > 0 && chosen.length === shown.length}
									onChange={(e) => setTicked(new Set(e.target.checked ? shown.map((s) => s.id) : []))}
								/>
							</th>
							<th>Name</th>
							<th className="wide">Status</th>
							<th>Address</th>
							<th>System</th>
							<th>Tags</th>
							<th>
								<span className="sr-only">Actions</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{shown.map((s) => (
							<tr key={s.id}>
								<td>
									<input type="checkbox" aria-label={`Select ${s.name}`} checked={ticked.has(s.id)} onChange={() => toggle(s.id)} />
								</td>
								<td>
									<Link href={`/servers/${s.id}`} data-row className="font-medium hover:text-accent">
										{s.name}
									</Link>
								</td>
								<td className="wide">
									<StateLine server={s} />
								</td>
								<td className="text-muted">
									{s.user}@{s.host}
									{s.port !== 22 && `:${s.port}`}
									{s.jumpId && ` through ${servers.find((j) => j.id === s.jumpId)?.name}`}
								</td>
								<td className="text-muted">{s.caps?.distro}</td>
								<td>
									<span className="flex gap-1">
										{s.tags.map((t) => (
											<Tag key={t}>{t}</Tag>
										))}
									</span>
								</td>
								<td>
									<span className="flex justify-end">
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Edit ${s.name}`} title="Edit" onClick={() => editServer(s)}>
											<Pencil size={13} />
										</button>
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => removeServer(s)}>
											<Trash2 size={13} />
										</button>
									</span>
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{!shown.length && <Empty>{servers.length ? 'Nothing matches' : 'No servers yet'}</Empty>}
			</div>
		</div>
	);
}

import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Run, Snippet } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { ago, plural } from '../lib/format.ts';
import { navigate, useLocation } from '../lib/router.tsx';
import { matchesServer, useStore } from '../lib/store.ts';
import { askSudoFor, confirm, prompt } from '../ui/dialogs.tsx';
import { SearchInput } from '../ui/inputs.tsx';
import { RunView } from '../ui/RunView.tsx';
import { Empty, Section, StateIcon, Swap } from '../ui/ui.tsx';
import { updateServers } from './Servers.tsx';

export function RunPage() {
	const servers = useStore((s) => s.servers);
	const { searchParams: q } = useLocation();
	const snippetId = Number(q.get('snippet')) || null;
	const runId = q.get('run');
	const snippets = useLoad<Snippet[]>('/snippets');
	const runs = useLoad<Run[]>('/runs');
	const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set(q.get('servers')?.split(',').map(Number)));
	const [query, setQuery] = useState('');
	const [script, setScript] = useState('');
	const [sudo, setSudo] = useState(false);
	const snippet = snippets.data?.find((s) => s.id === snippetId);
	useEffect(() => {
		if (!snippet) return;
		setScript(snippet.script);
		setSudo(snippet.sudo);
	}, [snippet?.id]);

	const tags = [...new Set(servers.flatMap((s) => s.tags))].sort();
	const toggle = (ids: number[]) => {
		const next = new Set(chosen);
		const all = ids.every((id) => next.has(id));
		for (const id of ids) all ? next.delete(id) : next.add(id);
		setChosen(next);
	};
	const targets = servers.filter((s) => chosen.has(s.id));
	const listed = servers.filter((s) => matchesServer(s, query));
	const start = async (body: { script: string; sudo: boolean; serverIds: number[]; title?: string }) => {
		if (body.sudo && !(await askSudoFor(body.serverIds))) return;
		const r = await attempt(() => api.post<Run>('/runs', body));
		if (!r) return;
		navigate(`/run?run=${r.id}`);
		void runs.reload();
	};
	const run = async () => {
		if (targets.length > 1 && !(await confirm({ title: `Run on ${targets.length} servers?`, body: targets.map((s) => s.name).join(', '), action: 'Run' }))) return;
		await start({ script, sudo, serverIds: targets.map((s) => s.id), ...(snippet && snippet.script === script ? { title: snippet.name } : {}) });
	};
	const save = async () => {
		const same = snippet && confirm({ title: `Save changes to ${snippet.name}?`, action: 'Save' });
		if (snippet) {
			if (!(await same)) return;
			await attempt(() => api.put(`/snippets/${snippet.id}`, { name: snippet.name, script, sudo }), 'Saved');
		} else {
			const name = await prompt({ title: 'Save as a snippet', label: 'Name', action: 'Save' });
			if (!name) return;
			const all = await attempt(() => api.post<Snippet[]>('/snippets', { name, script, sudo }), 'Saved');
			const mine = all?.find((s) => s.name === name.trim());
			if (mine) navigate(`/run?snippet=${mine.id}`);
		}
		void snippets.reload();
	};

	return (
		<div className="grid items-start gap-3 p-3 lg:grid-cols-[240px_minmax(0,1fr)]">
			<div className="flex flex-col gap-3">
				<Section
					title="Servers"
					actions={
						<button type="button" className="btn btn-ghost" onClick={() => toggle(listed.map((s) => s.id))}>
							All
						</button>
					}
				>
					{tags.length > 0 && (
						<div className="flex flex-wrap gap-1 border-b border-line p-2" role="group" aria-label="Select by tag">
							{tags.map((t) => {
								const ids = servers.filter((s) => s.tags.includes(t)).map((s) => s.id);
								const on = ids.every((id) => chosen.has(id));
								return (
									<button key={t} type="button" aria-pressed={on} onClick={() => toggle(ids)} className="chip">
										{t}
									</button>
								);
							})}
						</div>
					)}
					{servers.length > 8 && (
						<div className="border-b border-line p-2">
							<SearchInput label="Filter servers" value={query} onChange={setQuery} />
						</div>
					)}
					<ul className="max-h-80 overflow-auto py-1">
						{listed.map((s) => (
							<li key={s.id}>
								<label className="flex items-center gap-2 px-3 py-1 hover:bg-raised">
									<input type="checkbox" checked={chosen.has(s.id)} onChange={() => toggle([s.id])} />
									<span className="flex-1 truncate">{s.name}</span>
									{s.state !== 'online' && <StateIcon state={s.state} size={12} />}
								</label>
							</li>
						))}
					</ul>
				</Section>
				<Section title="Snippets">
					<ul className="py-1">
						{snippets.data?.map((s) => (
							<li key={s.id} className={`group flex items-center pr-1.5 hover:bg-raised ${s.id === snippetId ? 'text-accent' : ''}`}>
								<button type="button" className="min-w-0 flex-1 truncate py-1 pl-3 text-left" onClick={() => navigate(`/run?snippet=${s.id}`)}>
									{s.name}
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-icon"
									aria-label={`Delete ${s.name}`}
									onClick={async () => {
										if (await confirm({ title: `Delete ${s.name}?`, action: 'Delete', danger: true })) {
											await attempt(() => api.delete(`/snippets/${s.id}`));
											void snippets.reload();
										}
									}}
								>
									<Trash2 size={12} />
								</button>
							</li>
						))}
						{snippets.data?.length === 0 && <li className="px-3 py-2 text-muted">Save a script to reuse it.</li>}
					</ul>
				</Section>
			</div>
			<div className="flex min-w-0 flex-col gap-3">
				<form
					className="panel flex flex-col gap-3 p-3"
					onSubmit={(e) => {
						e.preventDefault();
						void run();
					}}
				>
					<label>
						<span className="mb-1 block font-medium">{snippet ? snippet.name : 'Script'}</span>
						<textarea
							className="input font-mono text-xs"
							rows={7}
							spellCheck={false}
							placeholder="uptime"
							value={script}
							onChange={(e) => setScript(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit();
							}}
							required
						/>
					</label>
					<div className="flex flex-wrap items-center gap-3">
						<button type="submit" className="btn btn-primary" disabled={!targets.length || !script.trim()}>
							<Swap>{targets.length ? `Run on ${plural(targets.length, 'server')}` : 'Choose servers'}</Swap>
						</button>
						<label className="flex items-center gap-2">
							<input type="checkbox" checked={sudo} onChange={(e) => setSudo(e.target.checked)} /> As root
						</label>
						<button type="button" className="btn btn-ghost ml-auto" disabled={!script.trim() || (snippet?.script === script && snippet.sudo === sudo)} onClick={save}>
							{snippet ? 'Save changes' : 'Save as snippet'}
						</button>
					</div>
				</form>
				{runId && (
					<div className="panel overflow-hidden">
						<RunView key={runId} id={runId} finished={runs.reload} again={(r) => (r.kind === 'updates' ? updateServers : r.kind === 'script' ? (serverIds) => void start({ script: r.script, sudo: r.sudo, serverIds, title: r.title }) : undefined)} />
					</div>
				)}
				<Section title="Recent runs">
					{runs.data?.length ? (
						<ul className="py-1">
							{runs.data.map((r) => {
								const ok = r.targets.filter((t) => t.status === 'done').length;
								return (
									<li key={r.id}>
										<button type="button" className={`flex w-full items-center gap-3 px-3 py-1 text-left hover:bg-raised ${r.id === runId ? 'text-accent' : ''}`} onClick={() => navigate(`/run?run=${r.id}`)}>
											<span className="min-w-0 flex-1 truncate">{r.title}</span>
											<span className={ok === r.targets.length ? 'text-muted' : 'text-warn'}>
												{ok} of {r.targets.length} done
											</span>
											<span className="w-16 text-right text-xs text-muted">{ago(r.started)}</span>
										</button>
									</li>
								);
							})}
						</ul>
					) : (
						<Empty>Runs are listed here until Wyvern restarts</Empty>
					)}
				</Section>
			</div>
		</div>
	);
}

import { ArrowDown, ArrowUp, FolderSearch, GitBranch, Plus, TriangleAlert } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import type { FoundRepo, Repo, RepoStatus, RepoView, Run, ServerView } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { ago } from '../lib/format.ts';
import { Link, navigate, useLocation } from '../lib/router.tsx';
import { sameButReadings, useStore } from '../lib/store.ts';
import { askSudo, DialogForm, Field, showDialog } from '../ui/dialogs.tsx';
import { Select } from '../ui/inputs.tsx';
import { RunView } from '../ui/RunView.tsx';
import { Empty, Loader, Section, Slider, StateLine, Swap } from '../ui/ui.tsx';
import { GitHubRepos } from './GitHub.tsx';

export const repoName = (path: string) => path.slice(path.lastIndexOf('/') + 1) || '/';
export const repoHref = (r: Pick<Repo, 'serverId' | 'path'>, tab?: string) => `/repos/${r.serverId}?path=${encodeURIComponent(r.path)}${tab ? `&tab=${tab}` : ''}`;
export const isUp = (s: ServerView) => s.state === 'online' || s.state === 'degraded';

const views = [
	['/repos', 'On your servers'],
	['/repos/github', 'GitHub'],
] as const;

export function ReposPage() {
	const { pathname } = useLocation();
	return (
		<div className="flex flex-col gap-3 p-3">
			<nav aria-label="Repos" className="relative -mt-1 flex gap-1 border-b border-line">
				<Slider at={pathname} className="bottom-0 h-0.5 rounded-full bg-accent" />
				{views.map(([href, label]) => (
					<Link
						key={href}
						href={href}
						aria-current={pathname === href ? 'page' : undefined}
						className={`px-2 pt-1.5 pb-2 font-medium transition-colors duration-200 ${pathname === href ? 'text-accent' : 'text-muted hover:text-fg'}`}
					>
						{label}
					</Link>
				))}
			</nav>
			<div key={pathname} className="enter">
				{pathname === '/repos/github' ? <GitHubRepos /> : <OnServers />}
			</div>
		</div>
	);
}

function OnServers() {
	const servers = useStore((s) => s.servers);
	const runId = useLocation().searchParams.get('run');
	const repos = useLoad<Repo[]>('/repos');
	const [version, setVersion] = useState(0);
	const reload = () => {
		void repos.reload();
		setVersion((n) => n + 1);
	};
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2 px-1">
				<h1 className="mr-auto text-base font-semibold">Repos on your servers</h1>
				<button type="button" className="btn" disabled={!servers.some(isUp)} onClick={async () => (await addRepos()) && reload()}>
					<FolderSearch size={13} /> Find repos
				</button>
				<button type="button" className="btn btn-primary" disabled={!servers.some(isUp)} onClick={() => cloneDialog()}>
					<Plus size={13} /> Clone
				</button>
			</div>
			{runId && (
				<Section title="Clone" className="enter">
					<RunView id={runId} compact finished={reload} />
				</Section>
			)}
			<Loader load={repos}>
				{(all) =>
					all.length ? (
						<>
							{servers
								.filter((s) => all.some((r) => r.serverId === s.id))
								.map((s) => (
									<ServerRepos key={`${s.id} ${version}`} server={s} />
								))}
						</>
					) : (
						<div className="panel">
							<Empty>No repos yet. Find the ones that are on your servers, or clone a new one.</Empty>
						</div>
					)
				}
			</Loader>
		</div>
	);
}

const ServerRepos = memo(function ServerRepos({ server: s }: { server: ServerView }) {
	const load = useLoad<RepoView[]>(isUp(s) ? `/servers/${s.id}/repos` : null, 30_000);
	return (
		<Section title={<Link href={`/servers/${s.id}`} className="hover:text-accent">{s.name}</Link>}>
			{isUp(s) ? (
				<Loader load={load} serverId={s.id}>
					{(list) => <RepoTable repos={list} reload={load.reload} />}
				</Loader>
			) : (
				<div className="px-3 py-3">
					<StateLine server={s} />
				</div>
			)}
		</Section>
	);
}, (a, b) => sameButReadings(a.server, b.server));

export function RepoTable({ repos, reload }: { repos: RepoView[]; reload: () => void }) {
	const [busy, setBusy] = useState<string | null>(null);
	const pull = async (r: RepoView) => {
		setBusy(r.path);
		await attempt(() => api.post(`/servers/${r.serverId}/repo/pull`, { path: r.path }), `Pulled ${repoName(r.path)}`);
		setBusy(null);
		reload();
	};
	return (
		<div className="overflow-x-auto">
			<table className="grid-table">
				<thead>
					<tr>
						<th>Repo</th>
						<th>Branch</th>
						<th>State</th>
						<th className="wide">Last commit</th>
						<th>
							<span className="sr-only">Actions</span>
						</th>
					</tr>
				</thead>
				<tbody>
					{repos.map((r) => (
						<tr key={r.path}>
							<td>
								<Link href={repoHref(r)} data-row className="font-medium hover:text-accent" title={r.path}>
									{repoName(r.path)}
								</Link>
								<span className="ml-2 text-xs text-muted max-lg:hidden">{r.path}</span>
							</td>
							{r.status ? (
								<>
									<td className="text-muted">
										<Branch status={r.status} />
									</td>
									<td>
										<RepoState status={r.status} />
									</td>
									<td className="wide text-muted">{r.status.last && `${r.status.last.subject}, ${ago(r.status.last.when)}`}</td>
								</>
							) : (
								<td className="wide" colSpan={3}>
									<RepoError repo={r} reload={reload} />
								</td>
							)}
							<td>
								<span className="flex justify-end gap-1">
									{r.status?.upstream && (
										<button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => pull(r)}>
											<Swap>{busy === r.path ? 'Pulling' : 'Pull'}</Swap>
										</button>
									)}
								</span>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export function RepoError({ repo: r, reload }: { repo: RepoView; reload: () => void }) {
	const locked = r.error?.code === 'sudo-required';
	return (
		<span className="flex items-center gap-2 text-muted">
			<TriangleAlert size={13} className="shrink-0 text-warn" aria-label="Problem" />
			<span className="min-w-0 truncate">{locked ? 'It belongs to another account, so this needs your sudo password.' : r.error?.message}</span>
			{locked && (
				<button type="button" className="btn" onClick={() => void attempt(async () => (await askSudo(r.serverId)) && reload())}>
					Enter password
				</button>
			)}
		</span>
	);
}

export const Branch = ({ status: s }: { status: RepoStatus }) => (
	<span className="inline-flex items-center gap-1.5">
		<GitBranch size={13} aria-hidden /> <Swap>{s.branch ?? `at ${s.last?.hash.slice(0, 8) ?? 'nothing'}`}</Swap>
	</span>
);

export function RepoState({ status: s }: { status: RepoStatus }) {
	const parts: ReactNode[] = [];
	if (s.busy) parts.push(<span key="busy" className="text-warn">{s.busy} in progress</span>);
	if (s.conflicts) parts.push(<span key="conflicts" className="text-crit">{s.conflicts} in conflict</span>);
	if (s.behind) parts.push(<span key="behind" className="inline-flex items-center gap-0.5 text-accent" title="Commits to pull, as of the last fetch"><ArrowDown size={12} aria-label="To pull:" /> <Swap>{String(s.behind)}</Swap></span>);
	if (s.ahead) parts.push(<span key="ahead" className="inline-flex items-center gap-0.5 text-accent" title="Commits to push"><ArrowUp size={12} aria-label="To push:" /> <Swap>{String(s.ahead)}</Swap></span>);
	if (s.changed) parts.push(<span key="changed" className="text-warn"><Swap>{`${s.changed} changed`}</Swap></span>);
	return <span className="inline-flex items-center gap-3">{parts.length ? parts : <span className="text-muted">Clean</span>}</span>;
}

// ---- adding ----

export function ServerSelect({ value, onChange }: { value: number; onChange: (id: number) => void }) {
	const servers = useStore((s) => s.servers).filter(isUp);
	return (
		<Field label="Server">
			<Select value={value} onChange={onChange} options={servers.map((s) => [s.id, s.name] as const)} />
		</Field>
	);
}
export const useFirstServer = () => useState(useStore((s) => s.servers.find(isUp)?.id ?? 0));

const addRepos = () => showDialog<boolean>((close) => <FindRepos close={close} />);
function FindRepos({ close }: { close: (added?: boolean) => void }) {
	const [server, setServer] = useFirstServer();
	const found = useLoad<FoundRepo[]>(`/servers/${server}/repos/found`);
	const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
	return (
		<DialogForm
			title="Find repos on a server"
			submit="Add"
			onCancel={() => close()}
			onSubmit={async (d) => {
				const other = String(d.get('other')).trim();
				const paths = [...chosen, ...(other ? [other] : [])];
				if (!paths.length) throw new Error('Choose a repo or enter a path.');
				for (const path of paths) await api.post(`/servers/${server}/repos`, { path });
				close(true);
			}}
		>
			<ServerSelect
				value={server}
				onChange={(id) => {
					setServer(id);
					setChosen(new Set());
				}}
			/>
			<div className="max-h-70 min-h-24 overflow-auto rounded-lg border border-line py-1">
				<Loader load={found} serverId={server}>
					{(list) =>
						list.length ? (
							<ul>
								{list.map((r) => (
									<li key={r.path}>
										<label className="flex items-start gap-2.5 px-3 py-1.5 hover:bg-raised">
											<input
												type="checkbox"
												className="mt-0.5"
												checked={chosen.has(r.path)}
												onChange={() => {
													const next = new Set(chosen);
													if (!next.delete(r.path)) next.add(r.path);
													setChosen(next);
												}}
											/>
											<span className="min-w-0">
												<span className="block truncate font-medium">{r.path}</span>
												<span className="block truncate text-xs text-muted">{[r.branch, r.remote].filter(Boolean).join(', ')}</span>
											</span>
										</label>
									</li>
								))}
							</ul>
						) : (
							<p className="px-3 py-3 text-muted">Nothing new in the home folders, /srv, /opt or /var/www.</p>
						)
					}
				</Loader>
			</div>
			<Field label="Or a path" hint="Only add repos you trust. Git can run programs that a repo's own settings name.">
				<input name="other" className="input" placeholder="/srv/app" autoComplete="off" spellCheck={false} />
			</Field>
		</DialogForm>
	);
}

/** Clones from any URL, or from a repo of the connected GitHub account. */
export async function cloneDialog(github?: string) {
	const run = await showDialog<Run>((close) => <Clone github={github} close={close} />);
	if (run) navigate(`/repos?run=${run.id}`);
}
function Clone({ github, close }: { github?: string; close: (run?: Run) => void }) {
	const [server, setServer] = useFirstServer();
	const [url, setUrl] = useState('');
	const [path, setPath] = useState<string | null>(null);
	const name = /([\w.-]+?)(\.git)?\/?$/.exec(github ?? url)?.[1] ?? '';
	return (
		<DialogForm
			title={github ? `Clone ${github}` : 'Clone a repo'}
			submit="Clone"
			onCancel={() => close()}
			onSubmit={async (d) => close(await api.post<Run>(`/servers/${server}/repos/clone`, { path: d.get('path'), ...(github ? { github, write: d.get('write') === 'on' } : { url }) }))}
		>
			<ServerSelect value={server} onChange={setServer} />
			{!github && (
				<Field label="URL" hint="Private repos on GitHub are easier from the GitHub tab, which sets up access for you.">
					<input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/name" required autoFocus autoComplete="off" spellCheck={false} />
				</Field>
			)}
			<Field label="Into" hint="Created if it does not exist.">
				<input name="path" className="input" value={path ?? (name ? `/srv/${name}` : '')} onChange={(e) => setPath(e.target.value)} placeholder="/srv/app" required autoComplete="off" spellCheck={false} />
			</Field>
			{github && <WriteAccess />}
		</DialogForm>
	);
}
export const WriteAccess = () => (
	<div>
		<label className="flex items-center gap-2">
			<input type="checkbox" name="write" /> Let this server push
		</label>
		<p className="mt-1 text-xs text-muted">The server gets its own key, which opens only this repo. All copies of it on the server share that key. Your GitHub login never leaves Wyvern.</p>
	</div>
);

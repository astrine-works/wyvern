import { Ban, CircleAlert, CircleCheck, CircleDot, ExternalLink, GitPullRequest, LoaderCircle, Lock, Plus, RefreshCw } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import type { GitHubIssue, GitHubPull, GitHubPullDetail, GitHubRepo, GitHubRun, GitHubStatus, MergeMethod, Repo, RepoView, ServerView } from '../../shared/api.ts';
import { api, attempt, type Loaded, useLoad } from '../lib/api.ts';
import { ago, plural } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { useStore } from '../lib/store.ts';
import { confirm, DialogForm, Field, showDialog } from '../ui/dialogs.tsx';
import { CopyBox, Empty, Loader, Section, Tabs, Tag } from '../ui/ui.tsx';
import { cloneDialog, isUp, RepoTable } from './Repos.tsx';

const Out = ({ href, children }: { href: string; children: string }) => (
	<a href={href} target="_blank" rel="noreferrer" className="btn btn-ghost">
		<ExternalLink size={13} /> {children}
	</a>
);

/** Shows its content once an account is connected, and the way to connect one until then. */
function Connected({ children }: { children: (account: Loaded<GitHubStatus>) => React.ReactNode }) {
	const [waiting, setWaiting] = useState(false);
	const load = useLoad<GitHubStatus>('/github', waiting ? 2000 : 0);
	const flow = load.data?.flow ?? null;
	useEffect(() => setWaiting(flow !== null), [flow !== null]);
	return <Loader load={load}>{(s) => (s.user ? children(load) : <Connect status={s} reload={load.reload} />)}</Loader>;
}

function Connect({ status: s, reload }: { status: GitHubStatus; reload: () => Promise<void> }) {
	const [busy, setBusy] = useState(false);
	const connect = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const clientId = String(new FormData(e.currentTarget).get('clientId')).trim();
		setBusy(true);
		await attempt(() => api.post('/github/connect', { clientId }));
		setBusy(false);
		void reload();
	};
	if (s.flow) {
		return (
			<Section title="Connect GitHub" className="enter mx-auto w-full max-w-140">
				<div className="flex flex-col gap-3 p-4">
					<p>Open GitHub, enter this code and approve the request.</p>
					<p className="text-center font-mono text-2xl font-semibold tracking-widest" data-testid="code">
						{s.flow.code}
					</p>
					<CopyBox text={s.flow.code} label="Copy the code" />
					<div className="flex items-center gap-2">
						<a href={s.flow.url} target="_blank" rel="noreferrer" className="btn btn-primary">
							<ExternalLink size={13} /> Open GitHub
						</a>
						<span className="flex items-center gap-1.5 text-muted" role="status">
							<LoaderCircle size={13} className="animate-spin" /> Waiting for you
						</span>
						<button type="button" className="btn btn-ghost ml-auto" onClick={async () => (await attempt(() => api.post('/github/cancel')), reload())}>
							Cancel
						</button>
					</div>
					<p className="text-xs text-muted">Only enter a code that you see here, in your own panel.</p>
				</div>
			</Section>
		);
	}
	return (
		<Section title="Connect GitHub" className="mx-auto w-full max-w-140">
			<form onSubmit={connect} className="flex flex-col gap-3 p-4">
				<p className="text-muted">See your repos, merge pull requests, handle issues, rerun failed checks, and clone private repos to your servers.</p>
				{s.problem && (
					<p role="alert" className="text-crit">
						{s.problem}
					</p>
				)}
				{!s.clientId && (
					<ol className="flex list-decimal flex-col gap-1 pl-5">
						<li>
							<a className="link" href="https://github.com/settings/applications/new" target="_blank" rel="noreferrer">
								Register an OAuth app on GitHub
							</a>
							. Any name works. Use <code className="font-mono text-xs">{location.origin}</code> for both URLs.
						</li>
						<li>
							Tick <b>Enable Device Flow</b>.
						</li>
						<li>Copy its client ID to here. No secret is needed.</li>
					</ol>
				)}
				<Field label="Client ID" hint="You do this once. The app is yours, so nobody else is involved.">
					<input name="clientId" className="input font-mono" defaultValue={s.clientId ?? ''} required autoComplete="off" spellCheck={false} />
				</Field>
				<button type="submit" className="btn btn-primary self-start" disabled={busy}>
					Connect
				</button>
				<p className="text-xs text-muted">GitHub will say that this gives full access to your repos. OAuth has no smaller choice that includes private ones. Wyvern keeps the login encrypted and never sends it to your servers.</p>
			</form>
		</Section>
	);
}

export const GitHubRepos = () => <Connected>{(account) => <Repos account={account} />}</Connected>;

function Repos({ account }: { account: Loaded<GitHubStatus> }) {
	const load = useLoad<GitHubRepo[]>('/github/repos');
	const [query, setQuery] = useState('');
	const [refreshing, setRefreshing] = useState(false);
	const refresh = async () => {
		setRefreshing(true);
		await attempt(() => api.get('/github/repos?refresh=1'));
		await load.reload();
		setRefreshing(false);
	};
	const disconnect = async () => {
		if (!(await confirm({ title: 'Disconnect GitHub?', body: 'Wyvern forgets the login. Keys that servers already have keep working. To end the approval too, remove the app under Applications in your GitHub settings.', action: 'Disconnect', danger: true }))) return;
		await attempt(() => api.delete('/github'));
		void account.reload();
	};
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2 px-1">
				<input type="search" className="input max-w-70" placeholder="Filter repos" aria-label="Filter repos" value={query} onChange={(e) => setQuery(e.target.value)} />
				<button type="button" className="btn btn-ghost" disabled={refreshing} onClick={refresh}>
					<RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} /> Refresh
				</button>
				<span className="ml-auto text-muted">Connected as {account.data?.user}</span>
				<button type="button" className="btn btn-ghost" onClick={disconnect}>
					Disconnect
				</button>
			</div>
			<div className="panel overflow-x-auto">
				<Loader load={load}>
					{(all) => {
						const rows = all.filter((r) => `${r.slug} ${r.description}`.toLowerCase().includes(query.toLowerCase()));
						return rows.length ? (
							<table className="grid-table">
								<thead>
									<tr>
										<th>Repo</th>
										<th className="wide">Description</th>
										<th className="num" title="Issues and pull requests">
											Open
										</th>
										<th className="num">Pushed</th>
									</tr>
								</thead>
								<tbody>
									{rows.map((r) => (
										<tr key={r.slug} className={r.archived ? 'text-muted' : ''}>
											<td>
												<span className="flex items-center gap-2">
													<Link href={`/repos/github/${r.slug}`} data-row className="font-medium hover:text-accent">
														{r.slug}
													</Link>
													{r.private && <Lock size={12} className="text-muted" aria-label="Private" />}
													{r.archived && <Tag>archived</Tag>}
												</span>
											</td>
											<td className="wide text-muted">{r.description}</td>
											<td className="num">{r.open || ''}</td>
											<td className="num text-muted">{r.pushed ? ago(r.pushed) : ''}</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<Empty>{all.length ? 'Nothing matches' : 'This account has no repos'}</Empty>
						);
					}}
				</Loader>
			</div>
		</div>
	);
}

// ---- one repo ----

export const GitHubRepoPage = ({ slug }: { slug: string }) => <div className="p-3"><Connected>{() => <OneRepo slug={slug} />}</Connected></div>;

type View = 'pulls' | 'issues' | 'runs';
function OneRepo({ slug }: { slug: string }) {
	const repo = useLoad<GitHubRepo>(`/github/repos/${slug}`);
	const servers = useStore((s) => s.servers);
	const copies = useLoad<Repo[]>('/repos');
	const [view, setView] = useState<View>('pulls');
	return (
		<Loader load={repo}>
			{(r) => (
				<div className="flex flex-col gap-3">
					<header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
						<h1 className="text-lg font-semibold">{r.slug}</h1>
						{r.private && <Tag>private</Tag>}
						{r.archived && <Tag>archived</Tag>}
						<span className="min-w-0 truncate text-muted">{r.description}</span>
						<div className="ml-auto flex items-center gap-1">
							<Out href={r.url}>Open on GitHub</Out>
							<button type="button" className="btn btn-primary" disabled={!r.canAdmin || !servers.some(isUp)} title={r.canAdmin ? undefined : 'Only an admin of the repo can create a key for a server'} onClick={() => cloneDialog(r.slug)}>
								<Plus size={13} /> Clone to a server
							</button>
						</div>
					</header>
					{servers
						.filter((s) => isUp(s) && copies.data?.some((c) => c.serverId === s.id))
						.map((s) => (
							<Copies key={s.id} server={s} slug={r.slug} />
						))}
					<div>
						<Tabs label="Show" value={view} onChange={setView} options={[['pulls', 'Pull requests'], ['issues', 'Issues'], ['runs', 'Checks']]} />
					</div>
					<div key={view} className="enter">
						{view === 'pulls' ? <Pulls repo={r} /> : view === 'issues' ? <Issues repo={r} /> : <Runs repo={r} />}
					</div>
				</div>
			)}
		</Loader>
	);
}

function Copies({ server: s, slug }: { server: ServerView; slug: string }) {
	const load = useLoad<RepoView[]>(`/servers/${s.id}/repos`);
	const mine = load.data?.filter((r) => r.status?.github?.toLowerCase() === slug.toLowerCase()) ?? [];
	if (!mine.length) return null;
	return (
		<Section title={`On ${s.name}`} className="enter">
			<RepoTable repos={mine} reload={load.reload} />
		</Section>
	);
}

const rowClass = 'flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-raised';

function Pulls({ repo }: { repo: GitHubRepo }) {
	const load = useLoad<GitHubPull[]>(`/github/repos/${repo.slug}/pulls`);
	const open = async (p: GitHubPull) => {
		await showDialog((close) => <PullDialog repo={repo} pull={p} close={close} />);
		void load.reload();
	};
	return (
		<div className="panel">
			<Loader load={load}>
				{(list) =>
					list.length ? (
						<ul className="py-1">
							{list.map((p) => (
								<li key={p.number}>
									<button type="button" className={rowClass} onClick={() => open(p)}>
										<GitPullRequest size={14} className={`shrink-0 ${p.draft ? 'text-muted' : 'text-ok'}`} aria-hidden />
										<span className="min-w-0">
											<span className="block truncate font-medium">{p.title}</span>
											<span className="block truncate text-xs text-muted">
												#{p.number} by {p.author}, {p.head} into {p.base}
											</span>
										</span>
										{p.draft && <Tag>draft</Tag>}
										<span className="ml-auto shrink-0 text-xs text-muted">{ago(p.updated)}</span>
									</button>
								</li>
							))}
						</ul>
					) : (
						<Empty>No open pull requests</Empty>
					)
				}
			</Loader>
		</div>
	);
}

const mergeNames: Record<MergeMethod, string> = { squash: 'Squash into one commit', merge: 'Merge commit', rebase: 'Rebase' };
/** Why GitHub will not merge, or what to know before it does. */
const mergeNote = (p: GitHubPullDetail) =>
	p.draft ? 'This is still a draft.' : p.mergeable === false ? 'It conflicts with the branch it goes into.' : p.mergeState === 'blocked' ? 'The rules of this branch do not allow merging yet, such as a missing review or check.' : p.mergeState === 'unstable' ? 'Some checks have not passed.' : p.mergeState === 'behind' ? 'It is behind the branch it goes into.' : p.mergeable === null ? 'GitHub is still working out whether it can be merged.' : null;

function PullDialog({ repo, pull, close }: { repo: GitHubRepo; pull: GitHubPull; close: () => void }) {
	const base = `/github/repos/${repo.slug}/pulls/${pull.number}`;
	const load = useLoad<GitHubPullDetail>(base);
	return (
		<Loader load={load}>
			{(p) => {
				const note = mergeNote(p);
				const can = repo.canPush && !p.draft && p.mergeable !== false && p.mergeState !== 'blocked';
				return (
					<DialogForm
						title={`#${p.number} ${p.title}`}
						submit="Merge"
						disabled={!can}
						onCancel={close}
						onSubmit={async (d) => {
							await api.post(`${base}/merge`, { method: d.get('method'), sha: p.sha });
							close();
						}}
					>
						<p className="text-muted">
							{p.author} wants to merge {p.head} into {p.base}. {plural(p.files, 'file')}, <span className="text-ok">+{p.additions}</span> <span className="text-crit">-{p.deletions}</span>
						</p>
						{p.body && <div className="max-h-60 overflow-auto rounded-lg border border-line bg-bg p-3 break-words whitespace-pre-wrap">{p.body}</div>}
						{note && <p className="text-warn">{note}</p>}
						{can && (
							<Field label="How">
								<select name="method" className="input">
									{repo.merge.map((m) => (
										<option key={m} value={m}>
											{mergeNames[m]}
										</option>
									))}
								</select>
							</Field>
						)}
						<div className="flex gap-1">
							<Out href={p.url}>Review on GitHub</Out>
							{repo.canPush && (
								<button type="button" className="btn btn-ghost" onClick={async () => (await attempt(() => api.post(`${base}/state`, { state: 'closed' }), `Closed #${p.number}`)) && close()}>
									Close without merging
								</button>
							)}
						</div>
					</DialogForm>
				);
			}}
		</Loader>
	);
}

function Issues({ repo }: { repo: GitHubRepo }) {
	const base = `/github/repos/${repo.slug}/issues`;
	const load = useLoad<GitHubIssue[]>(base);
	const create = async () => {
		await showDialog((close) => (
			<DialogForm
				title="New issue"
				submit="Open issue"
				onCancel={() => close()}
				onSubmit={async (d) => {
					await api.post(base, { title: d.get('title'), body: d.get('body') });
					close();
				}}
			>
				<Field label="Title">
					<input name="title" className="input" maxLength={256} required autoFocus autoComplete="off" />
				</Field>
				<Field label="Description">
					<textarea name="body" className="input" rows={6} />
				</Field>
			</DialogForm>
		));
		void load.reload();
	};
	const open = async (i: GitHubIssue) => {
		await showDialog((close) => (
			<DialogForm
				title={`#${i.number} ${i.title}`}
				submit="Comment"
				onCancel={() => close()}
				onSubmit={async (d) => {
					await api.post(`${base}/${i.number}/comments`, { body: d.get('body') });
					close();
				}}
			>
				<p className="text-muted">
					Opened by {i.author}, {plural(i.comments, 'comment')}
				</p>
				{i.body && <div className="max-h-60 overflow-auto rounded-lg border border-line bg-bg p-3 break-words whitespace-pre-wrap">{i.body}</div>}
				<Field label="Comment">
					<textarea name="body" className="input" rows={3} required />
				</Field>
				<div className="flex gap-1">
					<Out href={i.url}>Open on GitHub</Out>
					{repo.canPush && (
						<button type="button" className="btn btn-ghost" onClick={async () => (await attempt(() => api.post(`${base}/${i.number}/state`, { state: 'closed' }), `Closed #${i.number}`)) && close()}>
							Close issue
						</button>
					)}
				</div>
			</DialogForm>
		));
		void load.reload();
	};
	return (
		<Section
			title="Open issues"
			actions={
				<button type="button" className="btn" disabled={repo.archived} onClick={create}>
					<Plus size={13} /> New issue
				</button>
			}
		>
			<Loader load={load}>
				{(list) =>
					list.length ? (
						<ul className="py-1">
							{list.map((i) => (
								<li key={i.number}>
									<button type="button" className={rowClass} onClick={() => open(i)}>
										<CircleDot size={14} className="shrink-0 text-ok" aria-hidden />
										<span className="min-w-0">
											<span className="block truncate font-medium">{i.title}</span>
											<span className="block truncate text-xs text-muted">
												#{i.number} by {i.author}
												{i.comments > 0 && `, ${plural(i.comments, 'comment')}`}
											</span>
										</span>
										{i.labels.slice(0, 4).map((l) => (
											<Tag key={l}>{l}</Tag>
										))}
										<span className="ml-auto shrink-0 text-xs text-muted">{ago(i.updated)}</span>
									</button>
								</li>
							))}
						</ul>
					) : (
						<Empty>No open issues</Empty>
					)
				}
			</Loader>
		</Section>
	);
}

const failed = ['failure', 'timed_out', 'startup_failure', 'action_required'];
function RunIcon({ run: r }: { run: GitHubRun }) {
	const [Icon, look] = !r.finished ? ([LoaderCircle, 'animate-spin text-muted'] as const) : r.state === 'success' ? ([CircleCheck, 'text-ok'] as const) : failed.includes(r.state) ? ([CircleAlert, 'text-crit'] as const) : ([Ban, 'text-muted'] as const);
	return <Icon size={14} className={`shrink-0 ${look}`} aria-label={r.state.replaceAll('_', ' ')} />;
}

function Runs({ repo }: { repo: GitHubRepo }) {
	const base = `/github/repos/${repo.slug}/runs`;
	const load = useLoad<GitHubRun[]>(base, 15_000);
	const act = async (r: GitHubRun, action: string, done: string) => {
		await attempt(() => api.post(`${base}/${r.id}`, { action }), done);
		void load.reload();
	};
	return (
		<div className="panel">
			<Loader load={load}>
				{(list) =>
					list.length ? (
						<ul className="py-1">
							{list.map((r) => (
								<li key={r.id} className="flex items-center gap-3 px-3 py-1.5 hover:bg-raised">
									<RunIcon run={r} />
									<a href={r.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 hover:text-accent">
										<span className="block truncate font-medium">{r.title}</span>
										<span className="block truncate text-xs text-muted">
											{r.workflow} on {r.branch}, {r.event.replaceAll('_', ' ')}
										</span>
									</a>
									<span className="shrink-0 text-xs text-muted">{ago(r.started)}</span>
									{repo.canPush &&
										(r.finished ? (
											<button type="button" className="btn btn-ghost w-24" onClick={() => act(r, failed.includes(r.state) ? 'rerun-failed-jobs' : 'rerun', 'Started again')}>
												{failed.includes(r.state) ? 'Rerun failed' : 'Rerun'}
											</button>
										) : (
											<button type="button" className="btn btn-ghost w-24" onClick={() => act(r, 'cancel', 'Cancelling')}>
												Cancel
											</button>
										))}
								</li>
							))}
						</ul>
					) : (
						<Empty>Nothing has run here</Empty>
					)
				}
			</Loader>
		</div>
	);
}

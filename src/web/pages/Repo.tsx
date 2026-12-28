import { ArrowDown, ArrowUp, ExternalLink, KeyRound, Plus, RefreshCw, Rocket, Trash2 } from 'lucide-react';
import { type FormEvent, memo, useState } from 'react';
import type { GitBranch, GitHubStatus, RepoChanges, RepoDetail, RepoStatus, Run, ServerView } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { ago, plural } from '../lib/format.ts';
import { Link, navigate, useLocation } from '../lib/router.tsx';
import { useServer, useStore } from '../lib/store.ts';
import { confirm, DialogForm, Field, prompt, showDialog } from '../ui/dialogs.tsx';
import { RunView } from '../ui/RunView.tsx';
import { Empty, Loader, Section, Slider, StateLine, Swap, Tag } from '../ui/ui.tsx';
import { Branch, isUp, RepoError, repoHref, repoName, RepoState, WriteAccess } from './Repos.tsx';

const tabs = [
	['commits', 'Commits'],
	['changes', 'Changes'],
	['branches', 'Branches'],
	['deploy', 'Deploy'],
] as const;

export function RepoPage({ id }: { id: number }) {
	const server = useServer(id);
	const live = useStore((s) => s.live);
	const { searchParams: q } = useLocation();
	const path = q.get('path') ?? '';
	if (!server) return live ? <Empty>This server is not in Wyvern any more.</Empty> : null;
	if (!isUp(server)) {
		return (
			<div className="flex justify-center p-10">
				<StateLine server={server} />
			</div>
		);
	}
	return <Detail key={path} server={server} path={path} tab={q.get('tab') ?? 'commits'} />;
}

function Detail({ server: s, path, tab }: { server: ServerView; path: string; tab: string }) {
	const root = `/servers/${s.id}/repo`;
	const at = `?path=${encodeURIComponent(path)}`;
	const load = useLoad<RepoDetail>(`${root}${at}`);
	const github = useLoad<GitHubStatus>('/github');
	const [busy, setBusy] = useState<string | null>(null);
	const act = async (action: string, body: object, done: string): Promise<boolean> => {
		setBusy(action);
		const ok = await attempt(() => api.post(`${root}/${action}`, { path, ...body }), done);
		setBusy(null);
		void load.reload();
		return ok !== undefined;
	};
	const remove = async () => {
		if (!(await confirm({ title: `Remove ${repoName(path)} from Wyvern?`, body: 'The files on the server stay as they are. A key made for it stays on GitHub until you delete it there.', action: 'Remove', danger: true }))) return;
		if (await attempt(() => api.delete(`/servers/${s.id}/repos${at}`), 'Removed')) navigate('/repos');
	};
	const link = (slug: string) =>
		showDialog((close) => (
			<DialogForm
				title={`Access to ${slug}`}
				submit="Create the key"
				onCancel={() => close()}
				onSubmit={async (d) => {
					await api.post(`${root}/link`, { path, github: slug, write: d.get('write') === 'on' });
					close();
					void load.reload();
				}}
			>
				<p className="text-muted">For when {s.name} cannot reach this repo on GitHub, or should push with a key of its own. The remote then uses SSH.</p>
				<WriteAccess />
			</DialogForm>
		));
	return (
		<Loader load={load} serverId={s.id}>
			{({ repo, commits, branches }) => {
				const st = repo.status;
				return (
					<div className="flex h-full flex-col">
						<header className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 pt-3 pb-2">
							<h1 className="text-lg font-semibold">{repoName(path)}</h1>
							<span className="text-muted">
								<Link href={`/servers/${s.id}`} className="hover:text-accent">
									{s.name}
								</Link>
								<Link href={`/servers/${s.id}/files?path=${encodeURIComponent(path)}`} className="ml-2 hover:text-accent" title="Open in Files">
									{path}
								</Link>
							</span>
							{st && (
								<>
									<span className="text-muted">
										<Branch status={st} />
									</span>
									<RepoState status={st} />
									<div className="ml-auto flex flex-wrap items-center gap-1">
										{st.github && github.data?.user && (
											<>
												<Link href={`/repos/github/${st.github}`} className="btn btn-ghost">
													<ExternalLink size={13} /> GitHub
												</Link>
												<button type="button" className="btn btn-ghost btn-icon" aria-label="GitHub access" title="Give this server its own key to the repo" onClick={() => link(st.github!)}>
													<KeyRound size={13} />
												</button>
											</>
										)}
										{st.remote && (
											<>
												<button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => act('fetch', {}, 'Fetched')} title={st.fetched ? `Last fetched ${ago(st.fetched)}` : 'Not fetched yet'}>
													<RefreshCw size={13} className={busy === 'fetch' ? 'animate-spin' : ''} /> Fetch
												</button>
												{(st.ahead > 0 || (!st.upstream && st.branch && st.last)) && (
													<button type="button" className="btn" disabled={busy !== null} onClick={() => act('push', {}, 'Pushed')}>
														<ArrowUp size={13} /> <Swap>{busy === 'push' ? 'Pushing' : 'Push'}</Swap>
													</button>
												)}
												{st.upstream && (
													<button type="button" className={`btn ${st.behind ? 'btn-primary' : ''}`} disabled={busy !== null} onClick={() => act('pull', {}, 'Up to date')}>
														<ArrowDown size={13} /> <Swap>{busy === 'pull' ? 'Pulling' : 'Pull'}</Swap>
													</button>
												)}
											</>
										)}
										<button type="button" className="btn btn-ghost btn-icon" aria-label="Remove from Wyvern" title="Remove from Wyvern" onClick={remove}>
											<Trash2 size={13} />
										</button>
									</div>
								</>
							)}
						</header>
						{!st ? (
							<div className="px-4 py-3">
								<RepoError repo={repo} reload={load.reload} />
							</div>
						) : (
							<>
								<nav aria-label="Repo" className="relative flex shrink-0 gap-1 overflow-x-auto border-b border-line px-3">
									<Slider at={tab} className="bottom-0 h-0.5 rounded-full bg-accent" />
									{tabs.map(([t, label]) => (
										<Link key={t} href={repoHref(repo, t)} aria-current={t === tab ? 'page' : undefined} className={`px-2 pt-1.5 pb-2 font-medium transition-colors duration-200 ${t === tab ? 'text-accent' : 'text-muted hover:text-fg'}`}>
											{label}
											{t === 'changes' && st.changed > 0 && <span className="ml-1.5 text-xs text-warn">{st.changed}</span>}
										</Link>
									))}
								</nav>
								<div className="min-h-0 flex-1 overflow-auto p-3">
									<div key={tab} className="enter">
										{tab === 'changes' ? (
											<Changes at={`${root}/changes${at}`} act={act} busy={busy !== null} canPush={st.remote !== null} />
										) : tab === 'branches' ? (
											<Branches branches={branches} act={act} busy={busy !== null} />
										) : tab === 'deploy' ? (
											<Deploy server={s} path={path} saved={repo} status={st} reload={load.reload} />
										) : (
											<div className="panel overflow-x-auto">
												<table className="grid-table">
													<tbody>
														{commits.map((c, i) => (
															<tr key={c.hash}>
																<td className="font-mono text-xs text-muted">{c.hash.slice(0, 8)}</td>
																<td className="wide" title={c.subject}>
																	{i < st.ahead && (
																		<span className="mr-2">
																			<Tag>not pushed</Tag>
																		</span>
																	)}
																	{c.subject}
																</td>
																<td className="text-muted">{c.author}</td>
																<td className="num text-muted">{ago(c.when)}</td>
															</tr>
														))}
													</tbody>
												</table>
												{!commits.length && <Empty>No commits yet</Empty>}
											</div>
										)}
									</div>
								</div>
							</>
						)}
					</div>
				);
			}}
		</Loader>
	);
}

type Act = (action: string, body: object, done: string) => Promise<boolean>;

const letters = { added: ['A', 'text-ok'], modified: ['M', 'text-warn'], deleted: ['D', 'text-crit'], renamed: ['R', 'text-accent'], conflict: ['!', 'text-crit'] } as const;

function Changes({ at, act, busy, canPush }: { at: string; act: Act; busy: boolean; canPush: boolean }) {
	const load = useLoad<RepoChanges>(at);
	const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
	const commit = async (e: FormEvent<HTMLFormElement>, c: RepoChanges) => {
		e.preventDefault();
		const form = e.currentTarget;
		const push = e.nativeEvent instanceof SubmitEvent && e.nativeEvent.submitter?.getAttribute('value') === 'push';
		const d = new FormData(form);
		const chosen = c.files.filter((f) => !skipped.has(f.path));
		const body = {
			message: d.get('message'),
			...(skipped.size ? { files: chosen.flatMap((f) => (f.from ? [f.from, f.path] : [f.path])) } : {}),
			...(c.author ? {} : { name: d.get('name'), email: d.get('email') }),
		};
		if (!(await act('commit', body, 'Committed'))) return;
		form.reset();
		setSkipped(new Set());
		if (push) await act('push', {}, 'Pushed');
		void load.reload();
	};
	return (
		<Loader load={load}>
			{(c) => {
				if (!c.files.length) return <Empty>Nothing has changed since the last commit.</Empty>;
				const chosen = c.files.filter((f) => !skipped.has(f.path)).length;
				return (
					<div className="grid items-start gap-3 lg:grid-cols-[340px_minmax(0,1fr)]">
						<Section title={plural(c.files.length, 'changed file')}>
							<ul className="max-h-90 overflow-auto py-1">
								{c.files.map((f) => {
									const [letter, tone] = letters[f.kind];
									return (
										<li key={f.path}>
											<label className="flex items-center gap-2 px-3 py-1 hover:bg-raised" title={f.from ? `${f.from} to ${f.path}` : f.path}>
												<input
													type="checkbox"
													checked={!skipped.has(f.path)}
													onChange={() => {
														const next = new Set(skipped);
														if (!next.delete(f.path)) next.add(f.path);
														setSkipped(next);
													}}
												/>
												<span className={`w-3 text-center font-mono text-xs ${tone}`} role="img" aria-label={f.kind}>
													{letter}
												</span>
												<span className="truncate">{f.path}</span>
											</label>
										</li>
									);
								})}
							</ul>
							<form onSubmit={(e) => commit(e, c)} className="flex flex-col gap-3 border-t border-line p-3">
								<Field label="Message">
									<textarea name="message" className="input" rows={3} required />
								</Field>
								{!c.author && (
									<>
										<Field label="Your name" hint="Git on this server does not know who you are. This is used for this commit only.">
											<input name="name" className="input" required autoComplete="name" />
										</Field>
										<Field label="Your email">
											<input name="email" type="email" className="input" required autoComplete="email" />
										</Field>
									</>
								)}
								<div className="flex gap-2">
									<button type="submit" className="btn btn-primary" disabled={busy || !chosen}>
										<Swap>{`Commit ${plural(chosen, 'file')}`}</Swap>
									</button>
									{canPush && (
										<button type="submit" value="push" className="btn" disabled={busy || !chosen}>
											Commit and push
										</button>
									)}
								</div>
							</form>
						</Section>
						<Section title="Differences">
							{c.diff ? <Diff text={c.diff} /> : <p className="px-3 py-3 text-muted">Only new files, which have nothing to compare with.</p>}
							{c.truncated && <p className="border-t border-line px-3 py-2 text-muted">Too long to show in full.</p>}
						</Section>
					</div>
				);
			}}
		</Loader>
	);
}

const tone = (line: string) => (/^(diff |index |--- |\+\+\+ )/.test(line) ? 'text-muted' : line.startsWith('+') ? 'bg-ok/8 text-ok' : line.startsWith('-') ? 'bg-crit/8 text-crit' : line.startsWith('@@') ? 'text-accent' : '');
const Diff = memo(({ text }: { text: string }) => (
	<pre className="max-h-[70vh] overflow-auto py-2 font-mono text-xs leading-[18px]">
		{text.split('\n').map((line, i) => (
			<span key={i} className={`block min-w-fit px-3 ${tone(line)}`}>
				{line || ' '}
			</span>
		))}
	</pre>
));

function Branches({ branches, act, busy }: { branches: GitBranch[]; act: Act; busy: boolean }) {
	const create = async () => {
		const name = await prompt({ title: 'New branch', label: 'Name', action: 'Create', hint: 'Starts at the current commit and switches to it.' });
		if (name) await act('switch', { branch: name.trim(), create: true }, `On ${name.trim()}`);
	};
	return (
		<Section
			title="Branches"
			actions={
				<button type="button" className="btn" disabled={busy} onClick={create}>
					<Plus size={13} /> New branch
				</button>
			}
		>
			<ul className="py-1">
				{branches.map((b) => {
					// checking out a branch that is only on the remote creates the local one
					const name = b.remote ? b.name.slice(b.name.indexOf('/') + 1) : b.name;
					return (
						<li key={`${b.remote} ${b.name}`} className="flex min-h-9 items-center gap-3 px-3 hover:bg-raised">
							<span className={`truncate ${b.current ? 'font-medium text-accent' : ''}`}>{name}</span>
							{b.remote && <Tag>only on {b.name.slice(0, b.name.indexOf('/'))}</Tag>}
							<span className="ml-auto text-xs text-muted">{ago(b.when)}</span>
							{b.current ? (
								<span className="w-16 text-center text-xs text-muted">Current</span>
							) : (
								<button type="button" className="btn btn-ghost w-16" disabled={busy} aria-label={`Switch to ${name}`} onClick={() => act('switch', { branch: name }, `On ${name}`)}>
									Switch
								</button>
							)}
						</li>
					);
				})}
				{!branches.length && <li className="px-3 py-2 text-muted">No branches yet</li>}
			</ul>
		</Section>
	);
}

function Deploy({ server: s, path, saved, status, reload }: { server: ServerView; path: string; saved: { deploy: string; deploySudo: boolean }; status: RepoStatus; reload: () => void }) {
	const [script, setScript] = useState(saved.deploy);
	const [sudo, setSudo] = useState(saved.deploySudo);
	const [run, setRun] = useState<string | null>(null);
	const same = script === saved.deploy && sudo === saved.deploySudo;
	const save = async () => {
		const ok = await attempt(() => api.put(`/servers/${s.id}/repo/deploy`, { path, deploy: script, sudo }), same ? undefined : 'Saved');
		reload();
		return ok !== undefined;
	};
	const deploy = async () => {
		if (!same && !(await save())) return;
		const r = await attempt(() => api.post<Run>(`/servers/${s.id}/repo/deploy`, { path }));
		if (r) setRun(r.id);
	};
	return (
		<div className="flex flex-col gap-3">
			<Section title="Deploy">
				<form
					className="flex flex-col gap-3 p-3"
					onSubmit={(e) => {
						e.preventDefault();
						void deploy();
					}}
				>
					<Field label="After pulling, run" hint={`Runs in ${path}. It does not run if the pull fails. Empty: only pull.`}>
						<textarea className="input font-mono text-xs" rows={5} spellCheck={false} value={script} onChange={(e) => setScript(e.target.value)} placeholder={'npm ci && npm run build\nsystemctl restart app'} />
					</Field>
					<div className="flex flex-wrap items-center gap-3">
						<button type="submit" className="btn btn-primary" disabled={!status.upstream}>
							<Rocket size={13} /> Deploy now
						</button>
						{s.caps?.sudo !== 'none' && (
							<label className="flex items-center gap-2">
								<input type="checkbox" checked={sudo} onChange={(e) => setSudo(e.target.checked)} /> Run the script as root
							</label>
						)}
						<button type="button" className="btn btn-ghost ml-auto" disabled={same} onClick={save}>
							Save
						</button>
					</div>
					{!status.upstream && <p className="text-muted">This branch does not follow one on a remote, so there is nothing to pull.</p>}
				</form>
			</Section>
			{run && (
				<Section title="Output" className="enter">
					<RunView key={run} id={run} compact finished={reload} again={() => () => void deploy()} />
				</Section>
			)}
		</div>
	);
}

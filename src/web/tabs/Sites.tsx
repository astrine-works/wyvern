import { Download, ExternalLink, FolderOpen, Lock, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import type { Run, ServerView, Site, SiteFile, Tunnel, WebInstall, WebServer } from '../../shared/api.ts';
import { api, attempt, type Loaded, useLoad } from '../lib/api.ts';
import { Link, navigate, notOurs, useLocation } from '../lib/router.tsx';
import { isUp, ServerSelect, useFirstServer } from '../pages/Repos.tsx';
import { confirm, DialogForm, Field, showDialog, toast } from '../ui/dialogs.tsx';
import { RunView } from '../ui/RunView.tsx';
import { getState, sameButReadings, useStore } from '../lib/store.ts';
import { Empty, Loader, Section, StateLine, Tabs, Tag } from '../ui/ui.tsx';

/** Where a browser finds a name from a config. Null for patterns and names that only make sense on the server. */
function linkTo(name: string | undefined, tls: boolean, port: number | null = null): URL | null {
	if (!name || /[*~^$()\\{}]/.test(name) || /^[:.]/.test(name)) return null;
	const url = URL.parse(/^https?:\/\//.test(name) ? name : `${tls ? 'https' : 'http'}://${name}`);
	if (url && port && !url.port) url.port = String(port);
	if (url && isLocal(url.hostname)) url.hostname = notOurs(url.hostname);
	return url;
}

const isLocal = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1';
/** Browsers look for .localhost on their own machine, so such a site needs a tunnel to the server. */
async function openLocal(serverId: number, url: URL) {
	const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
	const held = getState().tunnels.find((t) => t.serverId === serverId && t.port === port && isLocal(t.host));
	const tunnel = held ?? (await attempt(() => api.post<Tunnel>(`/servers/${serverId}/tunnels`, { host: '127.0.0.1', port })));
	if (!tunnel) return;
	url.port = String(tunnel.localPort);
	open(url, '_blank', 'noopener');
}

const outcome = (done: string, w: WebServer, loaded: boolean) => (loaded ? done : `${done}. ${w.title} is not running, so it counts from its next start.`);

export function Sites({ server: s }: { server: ServerView }) {
	const base = `/servers/${s.id}/sites`;
	const load = useLoad<WebServer[]>(base);
	const { searchParams: q } = useLocation();
	const [run, setRun] = useState<string | null>(null);
	const open = load.data?.flatMap((w) => w.sites.filter((x) => w.id === q.get('server') && x.file === q.get('file')).map((site) => ({ w, site })))[0];
	return (
		<div className={`grid h-full ${open ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : ''}`}>
			<div className="flex min-w-0 flex-col gap-3 overflow-auto p-3">
				{s.caps?.sudo !== 'none' && (
					<button type="button" className="btn btn-ghost self-end" onClick={async () => setRun((await installDialog(s.id)) ?? run)}>
						<Download size={13} /> Install a web server
					</button>
				)}
				{run && <Installing run={run} finished={load.reload} />}
				<Loader load={load} serverId={s.id}>
					{(all) =>
						all.length ? (
							all.map((w) => <Web key={w.id} server={s} web={w} load={load} selected={open?.site.file} />)
						) : (
							<div className="panel">
								<Empty>No nginx, OpenResty, Caddy or Apache was found. Web servers inside containers are not looked at.</Empty>
							</div>
						)
					}
				</Loader>
			</div>
			{open && <Edit key={open.site.file} server={s} web={open.w} site={open.site} reload={load.reload} close={() => navigate(base)} />}
		</div>
	);
}

/** The sites of every server. Opening one leads to its server. */
export function SitesPage() {
	const servers = useStore((s) => s.servers);
	const [run, setRun] = useState<string | null>(null);
	const [version, setVersion] = useState(0);
	const [without, setWithout] = useState<ReadonlySet<number>>(new Set());
	const empty = servers.filter((s) => without.has(s.id));
	return (
		<div className="flex flex-col gap-3 p-3">
			<div className="flex items-center px-1">
				<h1 className="text-base font-semibold">Sites</h1>
				<button type="button" className="btn ml-auto" disabled={!servers.some(isUp)} onClick={async () => setRun((await installDialog()) ?? run)}>
					<Download size={13} /> Install a web server
				</button>
			</div>
			{run && <Installing run={run} finished={() => setVersion((n) => n + 1)} />}
			{servers.map((s) => (
				<OnServer
					key={`${s.id} ${version}`}
					server={s}
					found={(any) =>
						setWithout((old) => {
							if (old.has(s.id) !== any) return old;
							const next = new Set(old);
							if (any) next.delete(s.id);
							else next.add(s.id);
							return next;
						})
					}
				/>
			))}
			{empty.length > 0 && (
				<Section title="Without a web server">
					<p className="px-3 py-3 text-muted">No nginx, OpenResty, Caddy or Apache was found on {empty.map((s) => s.name).join(', ')}.</p>
				</Section>
			)}
			{!servers.length && (
				<div className="panel">
					<Empty>Add a server first. Its websites then show up here.</Empty>
				</div>
			)}
		</div>
	);
}
// `found` does the same for a server on every render, so only the server counts
const OnServer = memo(function OnServer({ server: s, found }: { server: ServerView; found: (any: boolean) => void }) {
	const up = isUp(s);
	const load = useLoad<WebServer[]>(up ? `/servers/${s.id}/sites` : null);
	const any = !up || load.data === undefined || load.data.length > 0;
	useEffect(() => found(any), [any]);
	if (!any) return null; // named together with the others
	if (up && load.data) return load.data.map((w) => <Web key={w.id} server={s} web={w} load={load} named />);
	return (
		<Section title={s.name}>
			{up ? (
				<Loader load={load} serverId={s.id}>
					{() => null}
				</Loader>
			) : (
				<div className="px-3 py-3">
					<StateLine server={s} />
				</div>
			)}
		</Section>
	);
}, (a, b) => sameButReadings(a.server, b.server));

const Installing = ({ run, finished }: { run: string; finished: () => void }) => (
	<Section title="Install" className="enter">
		<RunView key={run} id={run} compact finished={finished} />
	</Section>
);

const about: Record<WebInstall['offers'][number]['id'], string> = {
	caddy: 'Gets HTTPS certificates by itself. The easiest to start with.',
	nginx: 'Fast and everywhere, so most guides are written for it.',
	apache: 'For apps that come with .htaccess files.',
};
const order = Object.keys(about);

/** Resolves with the ID of the run that installs it. */
const installDialog = (server?: number) => showDialog<string>((close) => <Install only={server} close={close} />);
function Install({ only, close }: { only?: number; close: (run?: string) => void }) {
	const [first, setServer] = useFirstServer();
	const server = only ?? first;
	const load = useLoad<WebInstall>(`/servers/${server}/sites/install`);
	const free = load.data?.offers.filter((o) => !o.installed) ?? [];
	return (
		<DialogForm
			title="Install a web server"
			submit="Install"
			disabled={!free.length}
			onCancel={() => close()}
			onSubmit={async (d) => {
				const web = d.get('web');
				if (!web) throw new Error('Choose one.');
				close((await api.post<Run>(`/servers/${server}/sites/install`, { server: web, firewall: d.get('firewall') === 'on' })).id);
			}}
		>
			{!only && <ServerSelect value={server} onChange={setServer} />}
			<Loader load={load} serverId={server}>
				{(o) => (
					<>
						<fieldset key={server} className="overflow-hidden rounded-lg border border-line py-1">
							<legend className="sr-only">Web server</legend>
							{o.offers
								.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
								.map((x) => (
									<label key={x.id} className={`flex items-start gap-2.5 px-3 py-2 ${x.installed ? 'text-muted' : 'hover:bg-raised'}`}>
										<input type="radio" name="web" value={x.id} className="mt-0.5" disabled={x.installed} />
										<span>
											<span className="font-medium">{x.title}</span>
											{x.installed && ' is installed'}
											<span className="block text-xs text-muted">{about[x.id]}</span>
										</span>
									</label>
								))}
						</fieldset>
						{o.taken.length > 0 && free.length > 0 && (
							<p className="text-warn">
								{o.taken.map((t) => `Port ${t.port} is used by ${t.process ?? 'another program'}`).join('. ')}. Two web servers cannot share a port, so a second one will probably not start until you change that.
							</p>
						)}
						{o.firewall && free.length > 0 && (
							<div>
								<label className="flex items-center gap-2">
									<input type="checkbox" name="firewall" /> Open ports 80 and 443 in the firewall
								</label>
								<p className="mt-1 text-xs text-muted">Visitors cannot reach your sites while a firewall blocks these.</p>
							</div>
						)}
						<p className="text-xs text-muted">
							OpenResty works too, but has{' '}
							<a className="link" href="https://openresty.org/en/linux-packages.html" target="_blank" rel="noreferrer">
								its own way to install
							</a>
							. Wyvern finds it once it is there.
						</p>
					</>
				)}
			</Loader>
		</DialogForm>
	);
}

function Web({ server: s, web: w, load, selected, named }: { server: ServerView; web: WebServer; load: Loaded<WebServer[]>; selected?: string; named?: boolean }) {
	const base = `/servers/${s.id}/sites`;
	const [busy, setBusy] = useState(false);
	const [run, setRun] = useState<string | null>(null);
	const can = s.caps?.sudo !== 'none';
	const act = async (path: string, body: object, done: string) => {
		setBusy(true);
		const r = await attempt(() => api.post<{ loaded: boolean }>(`${base}${path}`, { server: w.id, ...body }));
		if (r) toast(outcome(done, w, r.loaded));
		setBusy(false);
		void load.reload();
		return r !== undefined;
	};
	const test = async () => {
		const r = await attempt(() => api.post<{ message: string }>(`${base}/test`, { server: w.id }));
		if (r) toast(r.message);
	};
	const create = async () => {
		if (!w.canCreate) {
			const sure = await confirm({ title: `Give ${w.title} a folder for sites?`, body: `${w.config} holds everything so far. Wyvern adds one line to it, so that each site can have a file of its own. Existing sites stay as they are.`, action: 'Add it' });
			if (!sure || !(await act('/setup', {}, 'Ready for new sites'))) return;
		}
		await showDialog((close) => <Create web={w} base={base} close={close} />);
		void load.reload();
	};
	const remove = async (site: Site) => {
		if (await confirm({ title: `Remove ${site.names[0] ?? site.name}?`, body: `Deletes ${site.file}. The files it serves stay. To keep the config, turn the site off instead.`, action: 'Remove', danger: true })) await act('/remove', { file: site.file }, 'Removed');
	};
	const certificate = async (site: Site) => {
		const r = await showDialog<Run>((close) => (
			<DialogForm title={`Certificate for ${site.names[0]}`} submit="Get it" onCancel={() => close()} onSubmit={async (d) => close(await api.post<Run>(`${base}/certificate`, { server: w.id, file: site.file, email: d.get('email') }))}>
				<p className="text-muted">Certbot asks Let's Encrypt for a certificate for {site.names.join(', ')} and changes the config to use it. The names must already lead to this server, and port 80 must be open.</p>
				<Field label="Your email" hint="Goes to Let's Encrypt. Using it accepts their terms.">
					<input name="email" type="email" className="input" required autoFocus autoComplete="email" />
				</Field>
			</DialogForm>
		));
		if (r) setRun(r.id);
	};
	const watch = (host: string) => attempt(() => api.put(`/servers/${s.id}/certs`, { targets: [...s.certs.map((c) => c.target), host] }), `Watching the certificate of ${host}`);
	return (
		<Section
			title={
				<>
					{named && (
						<Link href={base} className="mr-2 hover:text-accent">
							{s.name}
						</Link>
					)}
					<span className={named ? 'font-normal text-muted' : ''}>{w.title}</span> <span className="ml-1 font-normal text-muted">{w.version}</span>
					{!w.running && <span className="ml-2 font-normal text-warn">not running</span>}
				</>
			}
			actions={
				<>
					{s.caps?.init === 'systemd' && (
						<Link href={`/servers/${s.id}/services?unit=${w.unit}.service`} className="btn btn-ghost">
							Service
						</Link>
					)}
					{can && (
						<>
							<button type="button" className="btn btn-ghost" onClick={test}>
								Test config
							</button>
							<button type="button" className="btn" onClick={create}>
								<Plus size={13} /> New site
							</button>
						</>
					)}
				</>
			}
		>
			{run && (
				<div className="border-b border-line">
					<RunView id={run} compact finished={load.reload} />
				</div>
			)}
			{w.sites.length ? (
				<ul className="py-1">
					{w.sites.map((site) => {
						const label = site.names[0] ?? site.name;
						const host = site.names.find((n) => linkTo(n, true) && /\./.test(n));
						const url = linkTo(site.names[0], site.tls, site.port);
						return (
							<li key={site.file} className={`flex items-center gap-3 px-3 py-1.5 hover:bg-raised ${site.enabled ? '' : 'text-muted'}`}>
								<input
									type="checkbox"
									checked={site.enabled}
									disabled={busy || !can || !site.canToggle}
									aria-label={`${label}: on`}
									title={site.canToggle ? undefined : site.main ? 'Part of the main config' : 'This file cannot be turned off by its name'}
									onChange={() => act('/toggle', { file: site.file, enabled: !site.enabled }, `${label} is ${site.enabled ? 'off' : 'on'}`)}
								/>
								<span className="min-w-0 flex-1">
									<span className="flex items-center gap-2">
										<Link href={`${base}?server=${w.id}&file=${encodeURIComponent(site.file)}`} className={`truncate font-medium hover:text-accent ${site.file === selected ? 'text-accent' : ''}`}>
											{label}
										</Link>
										{site.names.length > 1 && <span className="text-xs text-muted">and {site.names.length - 1} more</span>}
										{site.tls && <Lock size={12} className="shrink-0 text-ok" aria-label="HTTPS" />}
										{site.main && <Tag>main config</Tag>}
									</span>
									<span className="block truncate text-xs text-muted">{[...site.upstreams, ...site.roots].join(', ') || site.file}</span>
								</span>
								<span className="flex shrink-0">
									{site.enabled && url && (
										<a
											href={url.href}
											target="_blank"
											rel="noreferrer"
											className="btn btn-ghost btn-icon"
											aria-label={`Open ${label}`}
											title="Open"
											onClick={(e) => {
												if (!isLocal(url.hostname) || !isLocal(location.hostname)) return;
												e.preventDefault();
												void openLocal(s.id, url);
											}}
										>
											<ExternalLink size={13} />
										</a>
									)}
									{site.roots[0]?.startsWith('/') && (
										<Link href={`/servers/${s.id}/files?path=${encodeURIComponent(site.roots[0])}`} className="btn btn-ghost btn-icon" aria-label={`Files of ${label}`} title="Files">
											<FolderOpen size={13} />
										</Link>
									)}
									{site.tls && host && !s.certs.some((c) => c.target === host.replace(/^https:\/\//, '')) && (
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Watch the certificate of ${label}`} title="Warn before the certificate runs out" onClick={() => watch(host.replace(/^https:\/\//, ''))}>
											<ShieldCheck size={13} />
										</button>
									)}
									{!site.tls && site.enabled && w.certbot && can && host && (
										<button type="button" className="btn btn-ghost" onClick={() => certificate(site)}>
											Get HTTPS
										</button>
									)}
									{can && !site.main && (
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove ${label}`} title="Remove" onClick={() => remove(site)}>
											<Trash2 size={13} />
										</button>
									)}
								</span>
							</li>
						);
					})}
				</ul>
			) : (
				<p className="px-3 py-3 text-muted">No sites yet</p>
			)}
		</Section>
	);
}

function Create({ web: w, base, close }: { web: WebServer; base: string; close: () => void }) {
	const [type, setType] = useState<'proxy' | 'folder'>('proxy');
	const [names, setNames] = useState('');
	const first = names.trim().split(/[\s,]+/)[0] ?? '';
	return (
		<DialogForm
			title={`New site in ${w.title}`}
			submit="Create"
			onCancel={close}
			onSubmit={async (d) => {
				const r = await api.post<{ loaded: boolean }>(base, { server: w.id, names, type, target: d.get('target') || (type === 'folder' && first ? `/var/www/${first}` : '') });
				toast(outcome(`${first} is on`, w, r.loaded));
				close();
			}}
		>
			<Field label="Domains" hint={w.id === 'caddy' ? 'Caddy gets certificates for these by itself once they lead to this server.' : 'Separated by spaces. They must lead to this server.'}>
				<input className="input" value={names} onChange={(e) => setNames(e.target.value)} placeholder="example.com www.example.com" required autoFocus autoCapitalize="off" autoComplete="off" spellCheck={false} />
			</Field>
			<div>
				<Tabs label="What it serves" value={type} onChange={setType} options={[['proxy', 'An app'], ['folder', 'A folder']]} />
			</div>
			{type === 'proxy' ? (
				<Field key="proxy" label="Where the app listens" hint="A port on this server, or an address.">
					<input name="target" className="input" placeholder="3000" required autoComplete="off" spellCheck={false} />
				</Field>
			) : (
				<Field key="folder" label="Folder" hint="Created if it does not exist.">
					<input name="target" className="input" placeholder={first ? `/var/www/${first}` : '/var/www/example.com'} autoComplete="off" spellCheck={false} />
				</Field>
			)}
		</DialogForm>
	);
}

function Edit({ server: s, web: w, site, reload, close }: { server: ServerView; web: WebServer; site: Site; reload: () => void; close: () => void }) {
	const base = `/servers/${s.id}/sites/file`;
	const load = useLoad<SiteFile>(`${base}?server=${w.id}&file=${encodeURIComponent(site.file)}`);
	const [text, setText] = useState<string | null>(null);
	const [problem, setProblem] = useState('');
	const [busy, setBusy] = useState(false);
	const dirty = text !== null && text !== load.data?.content;
	const save = async (hash: string) => {
		setBusy(true);
		setProblem('');
		try {
			const r = await api.put<{ loaded: boolean }>(base, { server: w.id, file: site.file, content: text, hash });
			toast(outcome('Tested and saved', w, r.loaded));
			await load.reload();
			setText(null);
			reload();
		} catch (e) {
			setProblem((e as Error).message);
		}
		setBusy(false);
	};
	const leave = async () => {
		if (!dirty || (await confirm({ title: 'Discard your changes?', action: 'Discard', danger: true }))) close();
	};
	return (
		<div className="flex min-h-0 min-w-0 flex-col p-3 xl:pl-0">
			<Section
				className="enter min-h-0 flex-1"
				title={<span className="break-all">{site.file}</span>}
				actions={
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Close the config" onClick={leave}>
						<X size={14} />
					</button>
				}
			>
				<Loader load={load} serverId={s.id}>
					{(f) => (
						<form
							className="flex min-h-90 flex-1 flex-col gap-3 p-3"
							onSubmit={(e) => {
								e.preventDefault();
								void save(f.hash);
							}}
						>
							<textarea aria-label="Config" className="input min-h-0 flex-1 resize-none font-mono text-xs" spellCheck={false} wrap="off" value={text ?? f.content} readOnly={s.caps?.sudo === 'none'} onChange={(e) => setText(e.target.value)} />
							{problem && (
								<pre role="alert" className="enter max-h-50 overflow-auto rounded-lg border border-line bg-bg p-2.5 text-xs break-words whitespace-pre-wrap text-crit">
									{problem}
								</pre>
							)}
							<div className="flex items-center gap-3">
								<button type="submit" className="btn btn-primary" disabled={busy || !dirty}>
									Test and save
								</button>
								<span className="text-xs text-muted">If {w.title} does not accept it, nothing changes.</span>
							</div>
						</form>
					)}
				</Loader>
			</Section>
		</div>
	);
}

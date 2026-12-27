import { KeyRound, Lock, Pencil, Power, RotateCw, Trash2, Unplug } from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import type { ServerView } from '../../shared/api.ts';
import { api, attempt } from '../lib/api.ts';
import { duration } from '../lib/format.ts';
import { Link, navigate } from '../lib/router.tsx';
import { setViewed, useServer, useStore } from '../lib/store.ts';
import { Containers } from '../tabs/Containers.tsx';
import { Files } from '../tabs/Files.tsx';
import { Logs } from '../tabs/Logs.tsx';
import { Network } from '../tabs/Network.tsx';
import { Overview } from '../tabs/Overview.tsx';
import { Processes } from '../tabs/Processes.tsx';
import { Services } from '../tabs/Services.tsx';
import { Sites } from '../tabs/Sites.tsx';
import { SystemTab } from '../tabs/System.tsx';
import { confirm } from '../ui/dialogs.tsx';
import { Boundary, Empty, Slider, Spinner, StateLine, Tag } from '../ui/ui.tsx';
import { Connect } from './Connect.tsx';
import { editServer, removeServer } from './Servers.tsx';

const TerminalTab = lazy(() => import('../tabs/Terminal.tsx'));

type Tab = 'overview' | 'terminal' | 'files' | 'sites' | 'services' | 'processes' | 'containers' | 'logs' | 'network' | 'system';

/** Only what this server supports. */
export function tabsFor(s: ServerView): [Tab, string][] {
	if (!s.caps) return [['overview', 'Overview']];
	const tabs: [Tab, string, boolean][] = [
		['overview', 'Overview', true],
		['terminal', 'Terminal', true],
		['files', 'Files', true],
		['sites', 'Sites', true],
		['services', 'Services', s.caps.init === 'systemd'],
		['processes', 'Processes', true],
		['containers', 'Containers', s.caps.docker !== null],
		['logs', 'Logs', true],
		['network', 'Network', true],
		['system', 'System', true],
	];
	return tabs.flatMap(([t, label, on]) => (on ? [[t, label]] : []));
}

export async function powerAction(s: ServerView, action: 'reboot' | 'poweroff') {
	const reboot = action === 'reboot';
	const sure = await confirm({
		title: `${reboot ? 'Reboot' : 'Shut down'} ${s.name}?`,
		body: reboot ? 'Everything on it stops until it is back.' : 'Wyvern cannot turn it on again. You need physical access or the console of your provider.',
		action: reboot ? 'Reboot' : 'Shut down',
		danger: true,
		type: s.name,
	});
	if (sure) await attempt(() => api.post(`/servers/${s.id}/power`, { action, confirm: s.name }), `${s.name} is ${reboot ? 'rebooting' : 'shutting down'}`);
}

export function ServerPage({ id, tab }: { id: number; tab: string }) {
	const s = useServer(id);
	const live = useStore((x) => x.live);
	useEffect(() => {
		setViewed([id]);
		return () => setViewed([]);
	}, [id]);
	if (!s) return live ? <Empty>This server is not in Wyvern any more.</Empty> : null;
	const tabs = tabsFor(s);
	const up = s.state === 'online' || s.state === 'degraded';
	const setup = s.state === 'unverified' || s.state === 'auth-failed' || s.state === 'hostkey-changed';
	const root = s.caps !== null && s.caps.sudo !== 'none';
	return (
		<div className="flex h-full flex-col">
			<header className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 pt-3 pb-2">
				<h1 className="text-lg font-semibold">{s.name}</h1>
				<StateLine server={s} />
				<span className="text-muted">
					{s.user}@{s.host}
					{s.port !== 22 && `:${s.port}`}
				</span>
				{s.sample && <span className="text-muted">up {duration(s.sample.uptime * 1000)}</span>}
				{s.tags.map((t) => (
					<Tag key={t}>{t}</Tag>
				))}
				<div className="ml-auto flex items-center gap-1">
					{s.sudoUntil && (
						<button type="button" className="btn btn-ghost" title="Forget the sudo password now" onClick={() => attempt(() => api.delete(`/servers/${id}/sudo`))}>
							<Lock size={13} /> Lock sudo
						</button>
					)}
					{(s.state === 'offline' || s.state === 'auth-failed') && (
						<button type="button" className="btn" onClick={() => attempt(() => api.post(`/servers/${id}/connect`))}>
							<RotateCw size={13} /> Reconnect
						</button>
					)}
					{up && root && (
						<>
							<button type="button" className="btn btn-ghost" onClick={() => powerAction(s, 'reboot')}>
								<RotateCw size={13} /> Reboot
							</button>
							<button type="button" className="btn btn-ghost btn-icon" aria-label="Shut down" title="Shut down" onClick={() => powerAction(s, 'poweroff')}>
								<Power size={13} />
							</button>
						</>
					)}
					{up && (
						<button type="button" className="btn btn-ghost btn-icon" aria-label="Reconnect" title="Reconnect and look again at what the server supports" onClick={() => attempt(() => api.post(`/servers/${id}/connect`))}>
							<Unplug size={13} />
						</button>
					)}
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Export key" title="Export the private key" onClick={() => exportKey(s)}>
						<KeyRound size={13} />
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Edit" title="Edit" onClick={() => editServer(s)}>
						<Pencil size={13} />
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Remove" title="Remove" onClick={async () => (await removeServer(s)) && navigate('/servers')}>
						<Trash2 size={13} />
					</button>
				</div>
			</header>
			{setup ? (
				<Connect server={s} />
			) : (
				<>
					<nav aria-label="Server" className="relative flex shrink-0 gap-1 overflow-x-auto border-b border-line px-3">
						<Slider at={tab} className="bottom-0 h-0.5 rounded-full bg-accent" />
						{tabs.map(([t, label]) => (
							<Link
								key={t}
								href={t === 'overview' ? `/servers/${id}` : `/servers/${id}/${t}`}
								aria-current={t === tab ? 'page' : undefined}
								className={`px-2 pt-1.5 pb-2 font-medium transition-colors duration-200 ${t === tab ? 'text-accent' : 'text-muted hover:text-fg'}`}
							>
								{label}
							</Link>
						))}
					</nav>
					<div className="min-h-0 flex-1 overflow-auto">
						<Boundary key={tab}>
							<div className="enter h-full">{tabs.some(([t]) => t === tab) ? <Content server={s} tab={tab as Tab} up={up} /> : <Empty>{s.name} does not support this.</Empty>}</div>
						</Boundary>
					</div>
				</>
			)}
		</div>
	);
}

function Content({ server, tab, up }: { server: ServerView; tab: Tab; up: boolean }): ReactNode {
	if (tab === 'overview') return <Overview server={server} />;
	if (tab === 'terminal') {
		// kept while offline: its scrollback is still worth reading
		return (
			<Suspense fallback={<Spinner />}>
				<TerminalTab server={server} />
			</Suspense>
		);
	}
	if (!up) return <Empty>{server.state === 'connecting' ? 'Connecting' : `${server.name} is offline. This comes back when the connection does.`}</Empty>;
	switch (tab) {
		case 'files':
			return <Files server={server} />;
		case 'sites':
			return <Sites server={server} />;
		case 'services':
			return <Services server={server} />;
		case 'processes':
			return <Processes server={server} />;
		case 'containers':
			return <Containers server={server} />;
		case 'logs':
			return <Logs server={server} />;
		case 'network':
			return <Network server={server} />;
		case 'system':
			return <SystemTab server={server} />;
	}
}

async function exportKey(s: ServerView) {
	const sure = await confirm({ title: `Export the key for ${s.name}?`, body: `Anyone who has this file can log in as ${s.user}. The export is recorded in the audit log.`, action: 'Download' });
	if (!sure) return;
	const k = await attempt(() => api.post<{ key: string }>(`/servers/${s.id}/export-key`));
	if (!k) return;
	const url = URL.createObjectURL(new Blob([k.key], { type: 'application/octet-stream' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = `${s.name}.key`;
	a.click();
	URL.revokeObjectURL(url);
}

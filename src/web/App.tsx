import { Bell, FolderGit2, Globe, LayoutList, LogOut, ScrollText, Search, Server, Settings, SquareTerminal, UserRound } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import type { AuditEntry } from '../shared/api.ts';
import { api, attempt } from './lib/api.ts';
import { Link, navigate, useLocation } from './lib/router.tsx';
import { setActivity, signedOut, useStore } from './lib/store.ts';
import { liveSessions } from './lib/terminals.ts';
import { AddServer } from './pages/AddServer.tsx';
import { ConnectAll } from './pages/ConnectAll.tsx';
import { AlertsPage } from './pages/Alerts.tsx';
import { AuditPage } from './pages/Audit.tsx';
import { Login, Setup } from './pages/Auth.tsx';
import { Fleet } from './pages/Fleet.tsx';
import { GitHubRepoPage } from './pages/GitHub.tsx';
import { RepoPage } from './pages/Repo.tsx';
import { ReposPage } from './pages/Repos.tsx';
import { RunPage } from './pages/Run.tsx';
import { ServerPage } from './pages/Server.tsx';
import { Servers } from './pages/Servers.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { SitesPage } from './tabs/Sites.tsx';
import { AlertsMenu } from './ui/AlertsMenu.tsx';
import { confirm, Overlays } from './ui/dialogs.tsx';
import { openPalette, usePaletteKey } from './ui/Palette.tsx';
import { Boundary, Empty, Spinner } from './ui/ui.tsx';

addEventListener('beforeunload', (e) => {
	if (liveSessions()) e.preventDefault();
});

export function App() {
	const auth = useStore((s) => s.auth);
	const { pathname } = useLocation();
	return (
		<>
			{auth === null ? <Spinner /> : auth.status === 'ok' ? <Shell /> : auth.status === 'setup' || pathname === '/setup' ? <Setup /> : <Login />}
			<Overlays />
		</>
	);
}

const nav = [
	['/', 'Fleet', LayoutList],
	['/servers', 'Servers', Server],
	['/sites', 'Sites', Globe],
	['/repos', 'Repos', FolderGit2],
	['/run', 'Run', SquareTerminal],
	['/alerts', 'Alerts', Bell],
	['/audit', 'Audit', ScrollText],
] as const;

function Shell() {
	const { pathname } = useLocation();
	const live = useStore((s) => s.live);
	const auth = useStore((s) => s.auth);
	usePaletteKey();
	// tabs of one server share a screen, so its header stays put between them
	const screen = /^\/servers\/\d+/.exec(pathname)?.[0] ?? (pathname === '/repos/github' ? '/repos' : pathname);
	const links = [...nav, ['/settings', 'Settings', Settings] as const];
	const active = links.findIndex(([href]) => (href === '/' ? pathname === '/' : pathname.startsWith(href)));
	useEffect(() => {
		if (pathname === '/setup' || pathname === '/login') navigate('/', { replace: true });
	}, [pathname]);
	useEffect(() => {
		void api.get<AuditEntry[]>('/audit').then((a) => setActivity(a.slice(0, 20)), () => {});
	}, []);
	const logout = async () => {
		const open = liveSessions();
		if (open && !(await confirm({ title: 'Log out?', body: `${open === 1 ? 'An open terminal' : `${open} open terminals`} will close.`, action: 'Log out' }))) return;
		await attempt(() => api.post('/logout'));
		signedOut();
	};
	return (
		<div className="grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[44px_minmax(0,1fr)] max-md:grid-rows-[44px_minmax(0,1fr)_48px] md:grid-cols-[216px_minmax(0,1fr)]">
			<header className="col-span-full flex items-center gap-3 border-b border-line px-4">
				<Link href="/" className="flex shrink-0 items-center gap-2.5 text-base font-semibold md:w-50">
					<img src="/icon.svg" alt="" width={20} height={20} /> wyvern
				</Link>
				<div className="flex min-w-0 flex-1 items-center justify-end gap-1 [&>.btn]:shrink-0">
					{!live && (
						<span role="status" className="mr-2 shrink-0 text-warn max-sm:hidden">
							Reconnecting to the panel
						</span>
					)}
					<AlertsMenu />
					<button type="button" onClick={openPalette} className="input mx-1 flex h-7 w-70 min-w-0 items-center gap-2 px-2 text-muted hover:text-fg">
						<Search size={13} className="shrink-0" /> <span className="truncate">Search or run</span>
						<kbd className="ml-auto shrink-0 font-sans text-xs max-sm:hidden">Ctrl K</kbd>
					</button>
					<Link href="/settings" className="btn btn-ghost" aria-label={`Settings for ${auth?.status === 'ok' ? auth.user : 'you'}`}>
						<UserRound size={13} /> <span className="max-sm:hidden">{auth?.status === 'ok' && auth.user}</span>
					</Link>
					<button type="button" className="btn btn-ghost btn-icon" onClick={logout} aria-label="Log out" title="Log out">
						<LogOut size={13} />
					</button>
				</div>
			</header>
			<nav aria-label="Main" className="relative flex gap-0.5 border-line p-2 max-md:order-last max-md:justify-around max-md:border-t md:flex-col md:border-r md:p-3">
				{active >= 0 && (
					<span
						aria-hidden
						className="lit absolute top-3 right-3 left-3 h-9 rounded-lg transition-transform duration-[240ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] max-md:hidden"
						style={{ transform: `translateY(${active * 38}px)` }}
					/>
				)}
				{links.map(([href, label, Icon], i) => (
					<Link
						key={href}
						href={href}
						aria-current={i === active ? 'page' : undefined}
						className={`relative flex h-9 items-center gap-3 rounded-lg px-3 font-medium transition-colors duration-200 ${i === active ? 'text-white max-md:text-accent' : 'text-muted hover:text-fg'}`}
					>
						<Icon size={16} /> <span className="max-md:sr-only">{label}</span>
					</Link>
				))}
			</nav>
			<main className="min-h-0 overflow-auto">
				<Boundary key={screen}>
					<div className="enter h-full">
						<Page path={pathname} />
					</div>
				</Boundary>
			</main>
		</div>
	);
}

function Page({ path }: { path: string }): ReactNode {
	const server = /^\/servers\/(\d+)(?:\/([a-z]+))?$/.exec(path);
	if (server) return <ServerPage key={server[1]} id={Number(server[1])} tab={server[2] ?? 'overview'} />;
	const repo = /^\/repos\/(\d+)$/.exec(path)?.[1];
	if (repo) return <RepoPage id={Number(repo)} />;
	const slug = /^\/repos\/github\/([\w-]+\/[\w.-]+)$/.exec(path)?.[1];
	if (slug) return <GitHubRepoPage key={slug} slug={slug} />;
	switch (path) {
		case '/':
			return <Fleet />;
		case '/servers':
			return <Servers />;
		case '/servers/new':
			return <AddServer />;
		case '/servers/connect':
			return <ConnectAll />;
		case '/sites':
			return <SitesPage />;
		case '/repos':
		case '/repos/github':
			return <ReposPage />;
		case '/run':
			return <RunPage />;
		case '/alerts':
			return <AlertsPage />;
		case '/audit':
			return <AuditPage />;
		case '/settings':
			return <SettingsPage />;
	}
	return (
		<Empty>
			There is nothing at this address.{' '}
			<Link href="/" className="link">
				Go to the fleet
			</Link>
		</Empty>
	);
}

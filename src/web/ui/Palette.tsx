import { useEffect, useMemo, useRef, useState } from 'react';
import type { ServerView, Snippet } from '../../shared/api.ts';
import { api } from '../lib/api.ts';
import { navigate } from '../lib/router.tsx';
import { getState } from '../lib/store.ts';
import { powerAction, tabsFor } from '../lib/serverActions.ts';
import { showDialog } from './dialogs.tsx';
import { StateIcon } from './ui.tsx';

interface Item {
	label: string;
	hint: string;
	server?: ServerView;
	run: () => void;
}

let shown = false;
export function openPalette() {
	if (shown) return;
	shown = true;
	void showDialog<Item>((close) => <Palette close={close} />).then((item) => {
		shown = false;
		item?.run();
	});
}

/** Ctrl K anywhere except in a terminal, which receives every key. */
export function usePaletteKey() {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k' && !(e.target as Element).closest?.('.xterm')) {
				e.preventDefault();
				openPalette();
			}
		};
		addEventListener('keydown', onKey);
		return () => removeEventListener('keydown', onKey);
	}, []);
}

function items(snippets: Snippet[]): Item[] {
	const { servers } = getState();
	const here = Number(/^\/servers\/(\d+)/.exec(location.pathname)?.[1]);
	const go = (path: string) => () => navigate(path);
	const actions = (s: ServerView): Item[] => [
		...tabsFor(s)
			.filter(([tab]) => tab !== 'overview')
			.map(([tab, label]) => ({ label: `${s.name}: ${label}`, hint: 'Open', server: s, run: go(`/servers/${s.id}/${tab}`) })),
		...(s.caps && s.caps.sudo !== 'none'
			? (['reboot', 'poweroff'] as const).map((a) => ({ label: `${s.name}: ${a === 'reboot' ? 'Reboot' : 'Shut down'}`, hint: 'Action', server: s, run: () => void powerAction(s, a) }))
			: []),
	];
	const current = servers.find((s) => s.id === here);
	return [
		...(current ? actions(current) : []),
		...servers.map((s) => ({ label: s.name, hint: s.host, server: s, run: go(`/servers/${s.id}`) })),
		...snippets.map((s) => ({ label: `Run: ${s.name}`, hint: 'Snippet', run: go(`/run?snippet=${s.id}`) })),
		{ label: 'Add a server', hint: 'Action', run: go('/servers/new') },
		{ label: 'Fleet', hint: 'Page', run: go('/') },
		{ label: 'Servers', hint: 'Page', run: go('/servers') },
		{ label: 'Sites', hint: 'Page', run: go('/sites') },
		{ label: 'Repos', hint: 'Page', run: go('/repos') },
		{ label: 'GitHub', hint: 'Page', run: go('/repos/github') },
		{ label: 'Run on many servers', hint: 'Page', run: go('/run') },
		{ label: 'Alerts', hint: 'Page', run: go('/alerts') },
		{ label: 'Audit log', hint: 'Page', run: go('/audit') },
		{ label: 'Settings', hint: 'Page', run: go('/settings') },
		...servers.filter((s) => s !== current).flatMap(actions),
	];
}

function Palette({ close }: { close: (item?: Item) => void }) {
	const [query, setQuery] = useState('');
	const [at, setAt] = useState(0);
	const [snippets, setSnippets] = useState<Snippet[]>([]);
	const list = useRef<HTMLUListElement>(null);
	useEffect(() => {
		api.get<Snippet[]>('/snippets').then(setSnippets, () => {});
	}, []);
	const all = useMemo(() => items(snippets), [snippets]);
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const found = all.filter((i) => words.every((w) => `${i.label} ${i.hint} ${i.server?.tags.join(' ') ?? ''}`.toLowerCase().includes(w))).slice(0, 50);
	useEffect(() => {
		list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); // returns a promise in newer browsers
	}, [at]);
	return (
		<div className="-m-5">
			<input
				autoFocus
				role="combobox"
				aria-expanded="true"
				aria-controls="palette"
				aria-activedescendant={found[at] ? `palette-${at}` : undefined}
				aria-label="Search servers and actions"
				placeholder="Server, page or action"
				className="h-11 w-full border-b border-line bg-transparent px-4 text-base outline-none placeholder:text-muted"
				value={query}
				onChange={(e) => {
					setQuery(e.target.value);
					setAt(0);
				}}
				onKeyDown={(e) => {
					if (e.key === 'ArrowDown') setAt(Math.min(at + 1, found.length - 1));
					else if (e.key === 'ArrowUp') setAt(Math.max(at - 1, 0));
					else if (e.key === 'Enter') close(found[at]);
					else return;
					e.preventDefault();
				}}
			/>
			<ul ref={list} id="palette" role="listbox" aria-label="Results" className="h-80 overflow-auto p-1.5">
				{found.map((i, n) => (
					<li
						key={`${i.label} ${i.hint} ${i.server?.id}`}
						id={`palette-${n}`}
						role="option"
						aria-selected={n === at}
						className={`flex h-8 cursor-pointer items-center gap-2 rounded-md px-2.5 ${n === at ? 'lit' : ''}`}
						onPointerMove={() => setAt(n)}
						onClick={() => close(i)}
					>
						{i.server && <StateIcon state={i.server.state} size={12} />}
						<span className="truncate">{i.label}</span>
						<span className={`ml-auto text-xs ${n === at ? 'opacity-75' : 'text-muted'}`}>{i.hint}</span>
					</li>
				))}
				{!found.length && <li className="px-2.5 py-6 text-center text-muted">Nothing matches</li>}
			</ul>
		</div>
	);
}

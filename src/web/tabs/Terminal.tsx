import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Terminal } from '@xterm/xterm';
import { Columns2, Plus, Rows2, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ServerView, StreamControl, StreamStatus } from '../../shared/api.ts';
import { navigate, useLocation } from '../lib/router.tsx';
import { wsUrl } from '../lib/store.ts';
import { getGroup, type Pane, refresh, setGroup, type TermTab, useGroup } from '../lib/terminals.ts';
import { confirm, prompt } from '../ui/dialogs.tsx';

const HIGH = 512 * 1024;
const LOW = 64 * 1024;
const FONT = '"JetBrains Mono Variable"';
let nextId = 1;
let openSearch = () => {};

const theme = {
	background: '#07060a',
	foreground: '#ece9f5',
	cursor: '#a78bfa',
	cursorAccent: '#07060a',
	selectionBackground: '#7c3aed80',
	black: '#231f30',
	brightBlack: '#6b647d',
	red: '#f87171',
	brightRed: '#fca5a5',
	green: '#4ade80',
	brightGreen: '#86efac',
	yellow: '#fbbf24',
	brightYellow: '#fde047',
	blue: '#7aa2f7',
	brightBlue: '#a5c0fb',
	magenta: '#c084fc',
	brightMagenta: '#d8b4fe',
	cyan: '#67e8f9',
	brightCyan: '#a5f3fc',
	white: '#d6d1e3',
	brightWhite: '#ffffff',
};

function createPane(server: number, opts: { container?: string; tmux?: string }): Pane {
	const el = document.createElement('div');
	el.className = 'h-full w-full overflow-hidden';
	const term = new Terminal({
		fontFamily: `${FONT}, monospace`,
		fontSize: 13,
		theme,
		cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches,
		scrollback: 10_000,
		allowProposedApi: true, // search decorations
	});
	const fit = new FitAddon();
	const search = new SearchAddon();
	term.loadAddon(fit);
	term.loadAddon(search);
	const encoder = new TextEncoder();
	let ws: WebSocket | null = null;
	let started = false;
	let disposed = false;

	const control = (m: StreamControl) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
	const setOpen = (open: boolean) => {
		pane.open = open;
		refresh();
	};
	const connect = () => {
		const q = new URLSearchParams({ cols: String(term.cols), rows: String(term.rows), ...opts });
		const socket = new WebSocket(wsUrl(`/ws/servers/${server}/terminal?${q}`));
		socket.binaryType = 'arraybuffer';
		ws = socket;
		let pending = 0;
		let paused = false;
		let told = false;
		const say = (text: string) => {
			told = true;
			term.write(`\r\n\x1b[0;2m${text} Press Enter to reconnect.\x1b[0m\r\n`);
		};
		socket.onmessage = (e) => {
			if (typeof e.data === 'string') {
				const m = JSON.parse(e.data) as StreamStatus;
				if (m.type === 'open') {
					setOpen(true);
					control({ type: 'resize', cols: term.cols, rows: term.rows });
				} else if (m.type === 'exit') say(m.code === null ? 'The connection was lost.' : 'The session has ended.');
				else say(m.message);
				return;
			}
			// xterm buffers whatever it is given, so `yes` has to be stopped at the source
			const data = new Uint8Array(e.data as ArrayBuffer);
			pending += data.length;
			term.write(data, () => {
				pending -= data.length;
				if (paused && pending < LOW) {
					paused = false;
					control({ type: 'pause', paused });
				}
			});
			if (!paused && pending > HIGH) {
				paused = true;
				control({ type: 'pause', paused });
			}
		};
		socket.onclose = () => {
			if (ws !== socket) return;
			ws = null;
			if (disposed) return;
			if (!told) say('The panel closed the connection.');
			setOpen(false);
		};
	};
	const send = (data: Uint8Array<ArrayBuffer>) => {
		if (ws?.readyState !== WebSocket.OPEN) return;
		for (let i = 0; i < data.length; i += 65_536) ws.send(data.subarray(i, i + 65_536));
	};
	term.onData((d) => {
		if (ws) send(encoder.encode(d));
		else if (d === '\r') connect();
	});
	term.onBinary((d) => send(Uint8Array.from(d, (c) => c.charCodeAt(0))));
	term.onResize(({ cols, rows }) => control({ type: 'resize', cols, rows }));
	term.attachCustomKeyEventHandler((e) => {
		if (!e.ctrlKey || !e.shiftKey) return true;
		const key = e.key.toLowerCase();
		if (key === 'c' && term.hasSelection()) {
			if (e.type === 'keydown') void navigator.clipboard.writeText(term.getSelection());
		} else if (key === 'f') {
			if (e.type === 'keydown') openSearch();
		} else return key !== 'v'; // the browser pastes
		e.preventDefault();
		return false;
	});
	const observer = new ResizeObserver(() => started && el.offsetParent && fit.fit());

	const pane: Pane = {
		id: nextId++,
		el,
		open: false,
		start() {
			if (started) return;
			started = true;
			// cells are measured once, so the font has to be there first
			void document.fonts.load(`13px ${FONT}`).finally(() => {
				if (disposed) return;
				term.open(el);
				fit.fit();
				observer.observe(el);
				connect();
				term.focus();
			});
		},
		focus: () => term.focus(),
		find: (text, back) => void (back ? search.findPrevious(text) : search.findNext(text, { incremental: false })),
		dispose() {
			disposed = true;
			observer.disconnect();
			ws?.close();
			term.dispose();
		},
	};
	return pane;
}

function addTab(server: number, title: string, opts: { container?: string; tmux?: string } = {}) {
	const tab: TermTab = { id: nextId++, title, direction: 'row', panes: [createPane(server, opts)] };
	setGroup(server, (g) => ({ tabs: [...g.tabs, tab], active: tab.id }));
}

export default function TerminalTab({ server: s }: { server: ServerView }) {
	const { tabs, active } = useGroup(s.id);
	const { searchParams } = useLocation();
	const [finding, setFinding] = useState(false);
	const container = searchParams.get('container');
	const online = s.state === 'online' || s.state === 'degraded';

	useEffect(() => {
		if (container) {
			navigate(`/servers/${s.id}/terminal`, { replace: true });
			addTab(s.id, searchParams.get('name') ?? container.slice(0, 12), { container });
		} else if (!getGroup(s.id).tabs.length && online) addTab(s.id, 'shell');
	}, [container, s.id]);
	useEffect(() => {
		openSearch = () => setFinding(true);
		return () => {
			openSearch = () => {};
		};
	}, []);

	const tab = tabs.find((t) => t.id === active);
	const close = async (t: TermTab, pane?: Pane) => {
		const gone = pane ? [pane] : t.panes;
		if (gone.some((p) => p.open) && !(await confirm({ title: 'Close this terminal?', body: 'Its session is still running and will end.', action: 'Close', danger: true }))) return;
		gone.forEach((p) => p.dispose());
		setGroup(s.id, (g) => {
			const left = g.tabs.map((x) => (x === t ? { ...x, panes: x.panes.filter((p) => !gone.includes(p)) } : x)).filter((x) => x.panes.length);
			return { tabs: left, active: left.some((x) => x.id === g.active) ? g.active : (left.at(-1)?.id ?? 0) };
		});
	};
	const split = (direction: TermTab['direction']) =>
		setGroup(s.id, (g) => ({ ...g, tabs: g.tabs.map((t) => (t.id === active ? { ...t, direction: t.panes.length > 1 ? t.direction : direction, panes: [...t.panes, createPane(s.id, {})] } : t)) }));

	return (
		<div className="flex h-full flex-col">
			<div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
				<div role="tablist" aria-label="Terminals" className="flex min-w-0 gap-1 overflow-x-auto">
					{tabs.map((t) => (
						<div key={t.id} className={`flex h-7 items-center rounded-md transition-colors duration-200 ${t.id === active ? 'lit' : 'text-muted hover:text-fg'}`}>
							<button type="button" role="tab" aria-selected={t.id === active} className="h-full max-w-44 truncate pl-2.5" onClick={() => setGroup(s.id, (g) => ({ ...g, active: t.id }))}>
								{t.title}
								{!t.panes.some((p) => p.open) && <span className="text-muted"> (ended)</span>}
							</button>
							<button type="button" className="px-1.5 opacity-60 transition-opacity hover:opacity-100" aria-label={`Close ${t.title}`} onClick={() => close(t)}>
								<X size={12} />
							</button>
						</div>
					))}
				</div>
				<button type="button" className="btn btn-ghost btn-icon" aria-label="New terminal" title="New terminal" disabled={!online} onClick={() => addTab(s.id, 'shell')}>
					<Plus size={14} />
				</button>
				<div className="ml-auto flex items-center gap-1">
					{s.caps?.tmux && (
						<button
							type="button"
							className="btn btn-ghost"
							disabled={!online}
							title="Attach to a tmux session, which survives a lost connection"
							onClick={async () => {
								const name = await prompt({ title: 'Attach to tmux', label: 'Session name', value: 'wyvern', action: 'Attach', hint: 'Created if it does not exist. It keeps running when the connection drops.' });
								if (name) addTab(s.id, `tmux ${name}`, { tmux: name });
							}}
						>
							tmux
						</button>
					)}
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Search" title="Search (Ctrl Shift F)" disabled={!tab} onClick={() => setFinding(!finding)}>
						<Search size={13} />
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Split right" title="Split right" disabled={!tab || !online} onClick={() => split('row')}>
						<Columns2 size={13} />
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Split down" title="Split down" disabled={!tab || !online} onClick={() => split('column')}>
						<Rows2 size={13} />
					</button>
				</div>
			</div>
			{finding && tab && (
				<form
					className="flex shrink-0 gap-2 border-b border-line p-2"
					onSubmit={(e) => {
						e.preventDefault();
						const text = String(new FormData(e.currentTarget).get('find'));
						const back = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'next';
						tab.panes.forEach((p) => p.find(text, back));
					}}
					onKeyDown={(e) => {
						if (e.key !== 'Escape') return;
						setFinding(false);
						tab.panes[0]?.focus();
					}}
				>
					<input name="find" className="input max-w-70" aria-label="Search the scrollback" autoFocus />
					<button type="submit" value="previous" className="btn">
						Previous
					</button>
					<button type="submit" value="next" className="btn">
						Next
					</button>
				</form>
			)}
			<div className="flex min-h-0 flex-1 gap-px bg-line" style={{ flexDirection: tab?.direction ?? 'row' }}>
				{tab?.panes.map((p) => (
					<div key={p.id} className="group relative min-h-0 min-w-0 flex-1 bg-bg">
						<Mount pane={p} />
						{tab.panes.length > 1 && (
							<button
								type="button"
								className="btn btn-icon absolute top-1.5 right-3 z-10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
								aria-label="Close this pane"
								onClick={() => close(tab, p)}
							>
								<X size={12} />
							</button>
						)}
					</div>
				))}
				{!tab && <div className="flex-1 bg-bg" />}
			</div>
		</div>
	);
}

function Mount({ pane }: { pane: Pane }) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		ref.current!.append(pane.el);
		pane.start();
		pane.focus();
		return () => pane.el.remove();
	}, [pane]);
	return <div ref={ref} className="absolute inset-0" />;
}

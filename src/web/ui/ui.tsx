import { ArrowDown, ArrowUp, Circle, CircleAlert, CircleCheck, CircleDashed, CircleHelp, Copy, KeyRound, LoaderCircle, ShieldAlert, TriangleAlert } from 'lucide-react';
import { Component, type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { Alert, ConnState, ServerView } from '../../shared/api.ts';
import { attempt, type Failure, type Loaded } from '../lib/api.ts';
import { duration } from '../lib/format.ts';
import { askSudo } from './dialogs.tsx';

const states: Record<ConnState, { label: string; tone: string; icon: typeof Circle }> = {
	online: { label: 'Online', tone: 'text-ok', icon: CircleCheck },
	degraded: { label: 'Degraded', tone: 'text-warn', icon: TriangleAlert },
	connecting: { label: 'Connecting', tone: 'text-muted', icon: LoaderCircle },
	offline: { label: 'Offline', tone: 'text-crit', icon: CircleAlert },
	'auth-failed': { label: 'Login refused', tone: 'text-crit', icon: KeyRound },
	'hostkey-changed': { label: 'Host key changed', tone: 'text-crit', icon: ShieldAlert },
	unverified: { label: 'Not connected yet', tone: 'text-muted', icon: CircleDashed },
};
export const stateLabel = (s: ConnState) => states[s].label;

export function StateIcon({ state, size = 14 }: { state: ConnState; size?: number }) {
	const { label, tone, icon: Icon } = states[state];
	return (
		<span key={state} className={`pop inline-flex shrink-0 ${tone}`} role="img" aria-label={label} title={label}>
			<Icon size={size} aria-hidden className={state === 'connecting' ? 'animate-spin' : ''} />
		</span>
	);
}
export function StateLine({ server }: { server: ServerView }) {
	const { label, tone } = states[server.state];
	const down = server.state !== 'online' && server.state !== 'connecting' && server.state !== 'unverified';
	return (
		<span className="inline-flex min-w-0 items-center gap-1.5">
			<StateIcon state={server.state} />
			<span className={tone}>
				<Swap>{label}</Swap>
			</span>
			{down && <span className="truncate text-muted">{[server.detail, duration(Date.now() - server.since)].filter(Boolean).join(', ')}</span>}
		</span>
	);
}

/** Lines up with the first line of text beside it. */
export function SeverityIcon({ severity }: { severity: Alert['severity'] }) {
	return severity === 'crit' ? (
		<CircleAlert size={14} className="mt-0.75 shrink-0 text-crit" aria-label="Critical" />
	) : (
		<TriangleAlert size={14} className="mt-0.75 shrink-0 text-warn" aria-label="Warning" />
	);
}

/** A live reading. It softens for a moment when it changes, without the old value lingering. */
export function Live({ children: text }: { children: string }) {
	const [s, set] = useState({ text, n: 0 });
	if (s.text !== text) set({ text, n: s.n + 1 });
	return (
		<span key={s.n} className={s.n ? 'swap-soft' : undefined}>
			{text}
		</span>
	);
}

/** Text that dissolves into its new value when it changes. Nothing moves on first render. */
export function Swap({ children: text }: { children: string }) {
	const [s, set] = useState({ text, old: '', n: 0 });
	if (s.text !== text) set({ text, old: s.text, n: s.n + 1 });
	if (!s.n) return <>{text}</>;
	return (
		<span key={s.n} className="swap" data-old={s.old}>
			<span>{text}</span>
		</span>
	);
}

/** Keeps the navigation when one page cannot show what a server sent. */
export class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
	override state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	override render() {
		return this.state.failed ? <Empty>This page could not be shown. Reload to try again.</Empty> : this.props.children;
	}
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="px-4 py-10 text-center text-muted">{children}</div>;
export const Spinner = () => (
	<div className="flex justify-center py-10 text-muted" role="status" aria-label="Loading">
		<LoaderCircle size={18} className="animate-spin" />
	</div>
);

/** Why something could not be shown, with the way out when there is one. */
export function Problem({ error, serverId, retry }: { error: Failure; serverId?: number; retry: () => void }) {
	const locked = error.code === 'sudo-required' && serverId !== undefined;
	return (
		<div role="alert" className="flex flex-col items-center gap-3 px-4 py-10 text-center">
			<span className="flex items-center gap-2 text-muted">
				{locked ? <KeyRound size={15} /> : <CircleAlert size={15} className="text-crit" aria-label="Problem" />}
				{error.message}
			</span>
			<button
				type="button"
				className="btn"
				onClick={() => {
					if (locked) void attempt(async () => (await askSudo(serverId)) && retry());
					else retry();
				}}
			>
				{locked ? 'Enter password' : 'Try again'}
			</button>
		</div>
	);
}

/** Loading, failed, empty or the content. Stale data stays visible while a refresh fails. */
export function Loader<T>({ load, serverId, children }: { load: Loaded<T>; serverId?: number; children: (data: T) => ReactNode }) {
	if (load.data !== undefined && load.error?.code !== 'sudo-required') return children(load.data);
	if (load.error) return <Problem error={load.error} serverId={serverId} retry={load.reload} />;
	return <Spinner />;
}

export function Sparkline({ values, width = 84, height = 18 }: { values: number[]; width?: number; height?: number }) {
	if (values.length < 2) return <span style={{ width }} className="inline-block max-md:hidden" />;
	const max = Math.max(20, ...values);
	const points = values.map((v, i) => `${((i / (values.length - 1)) * width).toFixed(1)},${(height - 1 - (v / max) * (height - 2)).toFixed(1)}`).join(' ');
	return (
		<svg width={width} height={height} aria-hidden className="shrink-0 text-accent max-md:hidden">
			<polyline points={points} pathLength={1} className="draw" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
		</svg>
	);
}

/** A percentage that calls attention to itself only when it is high. */
export function Level({ value, warn = 85, crit = 95 }: { value: number | null; warn?: number; crit?: number }) {
	if (value === null) return <span className="text-muted">...</span>;
	const high = value >= warn;
	return (
		<span className={`inline-flex items-center gap-1 ${value >= crit ? 'text-crit' : high ? 'text-warn' : ''}`}>
			{high && <TriangleAlert size={12} aria-label="High" />}
			<Live>{`${Math.round(value)}%`}</Live>
		</span>
	);
}

export function CopyBox({ text, label }: { text: string; label: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<div className="flex items-start gap-2 rounded-lg border border-line bg-bg p-2 pl-3">
			<code className="min-w-0 flex-1 py-1 font-mono text-xs break-all">{text}</code>
			<button
				type="button"
				className="btn"
				aria-label={label}
				onClick={async () => {
					await navigator.clipboard.writeText(text);
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				}}
			>
				<Copy size={13} /> <Swap>{copied ? 'Copied' : 'Copy'}</Swap>
			</button>
		</div>
	);
}

export function Section({ title, actions, children, className = '' }: { title: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
	return (
		<section className={`panel flex min-w-0 flex-col ${className}`}>
			<header className="flex min-h-10 items-center gap-2 border-b border-line px-3 py-1.5 max-sm:flex-wrap">
				<h2 className="font-medium">{title}</h2>
				<div className="ml-auto flex items-center gap-2">{actions}</div>
			</header>
			{children}
		</section>
	);
}

export const Tag = ({ children }: { children: ReactNode }) => <span className="rounded border border-line px-1.5 text-xs text-muted">{children}</span>;

/** A highlight that slides to the marked sibling. The parent must be positioned, `at` changes with the mark. */
export function Slider({ at, className }: { at: string; className: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	const [box, setBox] = useState<{ x: number; width: number } | null>(null);
	useLayoutEffect(() => {
		const parent = ref.current!.parentElement!;
		const marked = parent.querySelector<HTMLElement>('[aria-pressed=true], [aria-current=page]');
		if (!marked) return setBox(null);
		const place = () => setBox({ x: marked.offsetLeft, width: marked.offsetWidth });
		place();
		const resized = new ResizeObserver(place);
		resized.observe(parent);
		resized.observe(marked);
		return () => resized.disconnect();
	}, [at]);
	return <span ref={ref} aria-hidden hidden={!box} className={`slider ${className}`} style={box ? { width: box.width, transform: `translateX(${box.x}px)` } : undefined} />;
}

export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
	return (
		<div role="group" aria-label={label} className="relative inline-flex rounded-lg border border-line bg-bg p-0.5 shadow-[inset_0_1px_3px_rgb(0_0_0/0.5)]">
			<Slider at={value} className="lit inset-y-0.5 rounded-md" />
			{options.map(([v, text]) => (
				<button
					key={v}
					type="button"
					aria-pressed={v === value}
					onClick={() => onChange(v)}
					className={`relative h-6 rounded-md px-2 text-xs font-medium ${v === value ? 'text-white' : 'text-muted hover:text-fg'}`}
				>
					{text}
				</button>
			))}
		</div>
	);
}

export const Help = ({ text }: { text: string }) => (
	<span title={text} role="img" aria-label={text} className="inline-flex text-muted">
		<CircleHelp size={13} />
	</span>
);

export interface Sort<K> {
	key: K;
	down: boolean;
}
/** A column title that sorts by its column. `num` columns start with the highest. */
export function SortTh<K extends string>({ column, sort, onSort, num, className = num ? 'num' : '', children }: { column: K; sort: Sort<K>; onSort: (s: Sort<K>) => void; num?: boolean; className?: string; children: ReactNode }) {
	const on = sort.key === column;
	return (
		<th className={className} aria-sort={on ? (sort.down ? 'descending' : 'ascending') : 'none'}>
			<button type="button" className="inline-flex items-center gap-1 hover:text-fg" onClick={() => onSort({ key: column, down: on ? !sort.down : num === true })}>
				{children}
				{on && (sort.down ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
			</button>
		</th>
	);
}

/** Arrow keys move between rows; put data-row on the element that takes focus in each. */
export function rowKeys(e: KeyboardEvent<HTMLElement>) {
	if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
	const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row]')];
	const at = rows.findIndex((r) => r === document.activeElement || r.closest('tr')?.contains(document.activeElement));
	const next = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
	if (!next) return;
	e.preventDefault();
	next.focus();
}

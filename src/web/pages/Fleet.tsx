import { CircleAlert, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Alert, ConnState, ServerView } from '../../shared/api.ts';
import { describeAudit } from './Audit.tsx';
import { ago, duration, plural, rate } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { setViewed, useStore } from '../lib/store.ts';
import { Empty, Level, rowKeys, Section, Sparkline, StateIcon, StateLine, Live, Swap } from '../ui/ui.tsx';

const MOST = 12;
const trouble: ConnState[] = ['offline', 'auth-failed', 'hostkey-changed'];

export function Fleet() {
	const servers = useStore((s) => s.servers);
	const live = useStore((s) => s.live);
	const [tag, setTag] = useState<string | null>(null);
	const ids = servers.map((s) => s.id).join();
	useEffect(() => {
		setViewed(ids ? ids.split(',').map(Number) : []);
		return () => setViewed([]);
	}, [ids]);
	// "4m ago" has to move on even when nothing happens
	const [, tick] = useState(0);
	useEffect(() => {
		const t = setInterval(() => tick((n) => n + 1), 15_000);
		return () => clearInterval(t);
	}, []);

	if (!servers.length) {
		if (!live) return null;
		return (
			<Empty>
				<p className="mb-4 text-base text-fg">No servers yet</p>
				<Link href="/servers/new" className="btn btn-primary">
					<Plus size={14} /> Add a server
				</Link>
			</Empty>
		);
	}
	const tags = [...new Set(servers.flatMap((s) => s.tags))].sort();
	const shown = tag && tags.includes(tag) ? servers.filter((s) => s.tags.includes(tag)) : servers;
	const count = (...states: ConnState[]) => servers.filter((s) => states.includes(s.state)).length;
	const updates = servers.reduce((n, s) => n + (s.updates ?? 0), 0);
	const failed = servers.reduce((n, s) => n + (s.failedUnits?.length ?? 0), 0);
	const summary = [
		[count('online'), 'online', 'text-ok'],
		[count('degraded'), 'degraded', 'text-warn'],
		[count(...trouble), 'offline', 'text-crit'],
		[count('unverified', 'connecting'), 'waiting', 'text-muted'],
		[updates, updates === 1 ? 'update' : 'updates', ''],
		[failed, failed === 1 ? 'failed unit' : 'failed units', 'text-warn'],
	] as const;

	return (
		<div className="flex flex-col gap-3 p-3">
			<div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
				{summary.map(
					([n, label, tone], i) =>
						(i === 0 || n > 0) && (
							<span key={label} className="text-muted">
								<span className={`font-semibold ${n ? tone || 'text-fg' : 'text-fg'}`}>
									<Swap>{String(n)}</Swap>
								</span>{' '}
								{label}
							</span>
						),
				)}
				{tags.length > 0 && (
					<div role="group" aria-label="Filter by tag" className="ml-auto flex flex-wrap gap-1">
						{tags.map((t) => (
							<button
								key={t}
								type="button"
								aria-pressed={t === tag}
								onClick={() => setTag(t === tag ? null : t)}
								className={`h-6 rounded border px-2 text-xs ${t === tag ? 'border-accent text-accent' : 'border-line text-muted hover:text-fg'}`}
							>
								{t}
							</button>
						))}
					</div>
				)}
			</div>
			<div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
				<div className="panel overflow-x-auto">
					<table className="grid-table" onKeyDown={rowKeys}>
						<thead>
							<tr>
								<th>Name</th>
								<th>CPU</th>
								<th className="num">Memory</th>
								<th className="num">Disk</th>
								<th className="num">Load</th>
								<th className="num max-lg:hidden">Network</th>
								<th className="num">Uptime</th>
							</tr>
						</thead>
						<tbody>
							{shown.map((s) => (
								<Row key={s.id} server={s} />
							))}
						</tbody>
					</table>
				</div>
				<div className="flex flex-col gap-3">
					<Attention />
					<Activity />
				</div>
			</div>
		</div>
	);
}

function Row({ server: s }: { server: ServerView }) {
	const m = s.sample;
	return (
		<tr>
			<td>
				<Link href={`/servers/${s.id}`} data-row className="flex items-center gap-2 font-medium hover:text-accent">
					<StateIcon state={s.state} /> {s.name}
				</Link>
			</td>
			{m ? (
				<>
					<td>
						<span className="flex items-center gap-3">
							<span className="w-11">
								<Level value={m.cpu} warn={90} crit={101} />
							</span>
							<Sparkline values={s.spark} />
						</span>
					</td>
					<td className="num">
						<Level value={m.mem} warn={90} />
					</td>
					<td className="num">
						<Level value={m.disk} />
					</td>
					<td className="num"><Live>{m.load[0].toFixed(2)}</Live></td>
					<td className="num text-muted max-lg:hidden"><Live>{m.rx === null || m.tx === null ? '' : `${rate(m.rx)} in, ${rate(m.tx)} out`}</Live></td>
					<td className="num text-muted">{duration(m.uptime * 1000)}</td>
				</>
			) : (
				<td colSpan={6} className="wide">
					{s.state === 'online' ? <span className="text-muted">Waiting for metrics</span> : <StateLine server={s} />}
				</td>
			)}
		</tr>
	);
}

function Attention() {
	const alerts = useStore((s) => s.alerts);
	const servers = useStore((s) => s.servers);
	const groups = [...Map.groupBy(alerts, (a) => a.serverId).values()]; // alerts arrive worst first
	const waiting = servers.filter((s) => s.state === 'unverified');
	const reboot = servers.filter((s) => s.rebootRequired);
	const quiet = !alerts.length && !waiting.length && !reboot.length;
	const row = 'enter flex items-start gap-2 px-3 py-1.5 transition-colors hover:bg-raised';
	return (
		<Section title="Needs attention">
			{quiet && <p className="px-3 py-3 text-muted">Nothing</p>}
			<div className="py-1 empty:hidden">
				{groups.slice(0, MOST).map((list) => {
					const [first] = list as [Alert, ...Alert[]];
					const crit = list.some((a) => a.severity === 'crit');
					return (
						<Link key={first.serverId} href={`/servers/${first.serverId}`} className={row} title={list.map((a) => a.message).join('\n')}>
							{crit ? (
								<CircleAlert size={14} className="mt-0.75 shrink-0 text-crit" aria-label="Critical" />
							) : (
								<TriangleAlert size={14} className="mt-0.75 shrink-0 text-warn" aria-label="Warning" />
							)}
							<span className="min-w-0 flex-1 break-words">
								<span className="font-medium">{first.serverName}</span> <span className="text-muted">{first.message}</span>
								{list.length > 1 && <span className="text-muted"> and {list.length - 1} more</span>}
							</span>
							<span className="text-xs text-muted">{duration(Date.now() - Math.min(...list.map((a) => a.since)))}</span>
						</Link>
					);
				})}
				{groups.length > MOST && <p className="px-3 py-1.5 text-muted">and {plural(groups.length - MOST, 'more server')}</p>}
				{waiting.map((s) => (
					<Link key={s.id} href={`/servers/${s.id}`} className={row}>
						<StateIcon state="unverified" />
						<span>
							<span className="font-medium">{s.name}</span> <span className="text-muted">finish connecting</span>
						</span>
					</Link>
				))}
				{reboot.map((s) => (
					<Link key={s.id} href={`/servers/${s.id}/system`} className={row}>
						<TriangleAlert size={14} className="mt-0.75 shrink-0 text-warn" aria-label="Warning" />
						<span>
							<span className="font-medium">{s.name}</span> <span className="text-muted">restart to finish updates</span>
						</span>
					</Link>
				))}
			</div>
		</Section>
	);
}

function Activity() {
	const activity = useStore((s) => s.activity);
	return (
		<Section
			title="Recent activity"
			actions={
				<Link href="/audit" className="link text-xs">
					All
				</Link>
			}
		>
			<ul className="py-1">
				{activity.slice(0, 8).map((e) => (
					<li key={e.id} className="enter flex items-start gap-2 px-3 py-1">
						<span className="min-w-0 flex-1 truncate" title={e.detail}>
							{!e.ok && <span className="text-crit">Failed: </span>}
							{describeAudit(e)} {e.serverName && <span className="text-muted">on {e.serverName}</span>}
						</span>
						<span className="shrink-0 text-xs leading-5 text-muted">{ago(e.ts)}</span>
					</li>
				))}
				{!activity.length && <li className="px-3 py-2 text-muted">Nothing yet</li>}
			</ul>
		</Section>
	);
}

import { Plus } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import type { Alert, ConnState, ServerView } from '../../shared/api.ts';
import { describeAudit } from '../lib/audit.ts';
import { ago, duration, plural, rate } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { matchesServer, setViewed, useStore } from '../lib/store.ts';
import { SearchInput } from '../ui/inputs.tsx';
import { Empty, Level, rowKeys, Section, SeverityIcon, type Sort, SortTh, Sparkline, StateIcon, StateLine, Live, Swap } from '../ui/ui.tsx';

const MOST = 12;
const FEW = 8; // up to here nobody needs a search field
const trouble: ConnState[] = ['offline', 'auth-failed', 'hostkey-changed'];
type Column = 'name' | 'cpu' | 'mem' | 'disk' | 'load' | 'uptime';
const reading = (s: ServerView, key: Exclude<Column, 'name'>) => (s.sample ? ((key === 'load' ? s.sample.load[0] : s.sample[key]) ?? -1) : -1);

export function Fleet() {
	const servers = useStore((s) => s.servers);
	const live = useStore((s) => s.live);
	const [tag, setTag] = useState<string | null>(null);
	const [states, setStates] = useState<ConnState[] | null>(null);
	const [query, setQuery] = useState('');
	const [sort, setSort] = useState<Sort<Column>>({ key: 'name', down: false });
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
	const shown = servers.filter((s) => (!tag || !tags.includes(tag) || s.tags.includes(tag)) && (!states || states.includes(s.state)) && matchesServer(s, query));
	const { key } = sort;
	if (key !== 'name') shown.sort((a, b) => (sort.down ? reading(b, key) - reading(a, key) : reading(a, key) - reading(b, key)));
	else if (sort.down) shown.reverse();
	const count = (states: ConnState[]) => servers.filter((s) => states.includes(s.state)).length;
	const updates = servers.reduce((n, s) => n + (s.updates ?? 0), 0);
	const failed = servers.reduce((n, s) => n + (s.failedUnits?.length ?? 0), 0);
	const groups: [ConnState[], string, string][] = [
		[['online'], 'online', 'text-ok'],
		[['degraded'], 'degraded', 'text-warn'],
		[trouble, 'offline', 'text-crit'],
		[['unverified', 'connecting'], 'waiting', 'text-muted'],
	];
	const summary = [
		...groups.map(([of, label, tone]) => [count(of), label, tone, of] as const),
		[updates, updates === 1 ? 'update' : 'updates', '', null] as const,
		[failed, failed === 1 ? 'failed unit' : 'failed units', 'text-warn', null] as const,
	];

	return (
		<div className="flex flex-col gap-3 p-3">
			<div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
				{summary.map(([n, label, tone, of], i) => {
					if (i > 0 && n === 0) return null;
					const text = (
						<>
							<span className={`font-semibold ${n ? tone || 'text-fg' : 'text-fg'}`}>
								<Swap>{String(n)}</Swap>
							</span>{' '}
							{label}
						</>
					);
					const on = of !== null && states?.[0] === of[0];
					return of ? (
						<button key={label} type="button" aria-pressed={on} title={on ? 'Show all servers' : 'Show only these'} onClick={() => setStates(on ? null : of)} className={`underline-offset-4 hover:text-fg ${on ? 'text-fg underline' : 'text-muted'}`}>
							{text}
						</button>
					) : (
						<span key={label} className="text-muted">
							{text}
						</span>
					);
				})}
				{servers.length > FEW && <SearchInput label="Filter servers" className="ml-auto max-w-60" value={query} onChange={setQuery} />}
				{tags.length > 0 && (
					<div role="group" aria-label="Filter by tag" className={`flex flex-wrap gap-1 ${servers.length > FEW ? '' : 'ml-auto'}`}>
						{tags.map((t) => (
							<button
								key={t}
								type="button"
								aria-pressed={t === tag}
								onClick={() => setTag(t === tag ? null : t)}
								className="chip"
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
								<SortTh column="name" sort={sort} onSort={setSort}>
									Name
								</SortTh>
								<SortTh column="cpu" sort={sort} onSort={setSort} num className="">
									CPU
								</SortTh>
								<SortTh column="mem" sort={sort} onSort={setSort} num>
									Memory
								</SortTh>
								<SortTh column="disk" sort={sort} onSort={setSort} num>
									Disk
								</SortTh>
								<SortTh column="load" sort={sort} onSort={setSort} num>
									Load
								</SortTh>
								<th className="num max-lg:hidden">Network</th>
								<SortTh column="uptime" sort={sort} onSort={setSort} num>
									Uptime
								</SortTh>
							</tr>
						</thead>
						<tbody>
							{shown.map((s) => (
								<Row key={s.id} server={s} />
							))}
						</tbody>
					</table>
					{!shown.length && <Empty>Nothing matches</Empty>}
				</div>
				<div className="flex flex-col gap-3">
					<Attention />
					<Activity />
				</div>
			</div>
		</div>
	);
}

const Row = memo(function Row({ server: s }: { server: ServerView }) {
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
});

function Attention() {
	const alerts = useStore((s) => s.alerts).filter((a) => !a.dismissed);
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
					return (
						<Link key={first.serverId} href={`/servers/${first.serverId}`} className={row} title={list.map((a) => a.message).join('\n')}>
							<SeverityIcon severity={first.severity} />
							<span className="min-w-0 flex-1 break-words">
								<span className="font-medium">{first.serverName}</span> <span className="text-muted">{first.message}</span>
								{list.length > 1 && <span className="text-muted"> and {list.length - 1} more</span>}
							</span>
							<span className="text-xs text-muted">{duration(Date.now() - Math.min(...list.map((a) => a.since)))}</span>
						</Link>
					);
				})}
				{groups.length > MOST && <p className="px-3 py-1.5 text-muted">and {plural(groups.length - MOST, 'more server')}</p>}
				{waiting.length > 2 && (
					<Link href="/servers/connect" className={row}>
						<StateIcon state="unverified" />
						<span>
							<span className="font-medium">{waiting.length} servers</span> <span className="text-muted">finish connecting</span>
						</span>
					</Link>
				)}
				{waiting.length <= 2 && waiting.map((s) => (
					<Link key={s.id} href={`/servers/${s.id}`} className={row}>
						<StateIcon state="unverified" />
						<span>
							<span className="font-medium">{s.name}</span> <span className="text-muted">finish connecting</span>
						</span>
					</Link>
				))}
				{reboot.slice(0, MOST).map((s) => (
					<Link key={s.id} href={`/servers/${s.id}/system`} className={row}>
						<SeverityIcon severity="warn" />
						<span>
							<span className="font-medium">{s.name}</span> <span className="text-muted">restart to finish updates</span>
						</span>
					</Link>
				))}
				{reboot.length > MOST && <p className="px-3 py-1.5 text-muted">and {plural(reboot.length - MOST, 'more server')} to restart</p>}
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

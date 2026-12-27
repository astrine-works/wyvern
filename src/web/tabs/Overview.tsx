import { useMemo, useRef, useState } from 'react';
import type { MetricsRange, MetricsRow, Sample, ServerView } from '../../shared/api.ts';
import { useLoad } from '../lib/api.ts';
import { bytes, duration, plural, rate, shortDate } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { Chart, type Series } from '../ui/Chart.tsx';
import { Empty, Level, Loader, Section, Tabs } from '../ui/ui.tsx';

const cpu: Series[] = [{ label: 'CPU', at: 1 }];
const mem: Series[] = [{ label: 'Memory', at: 2 }];
const load: Series[] = [{ label: 'Load', at: 4 }];
const net: Series[] = [{ label: 'In', at: 5 }, { label: 'Out', at: 6 }];
const percent = (n: number) => `${Math.round(n)}%`;
const perSecond = (n: number) => rate(n);
const plain = (n: number) => n.toFixed(n < 10 ? 2 : 0);

const toRow = (s: Sample): MetricsRow => [s.ts, s.cpu, s.mem, s.disk, s.load[0], s.rx, s.tx];

/** The loaded history with samples that arrived since. */
function useRows(server: ServerView, range: MetricsRange) {
	const history = useLoad<MetricsRow[]>(`/servers/${server.id}/metrics?range=${range}`, range === '1h' ? 0 : 60_000);
	const extra = useRef<MetricsRow[]>([]);
	const { sample } = server;
	const last = extra.current.at(-1);
	if (sample && (!last || sample.ts > last[0])) extra.current = [...extra.current.slice(-720), toRow(sample)];
	const tail = extra.current;
	const rows = useMemo(() => {
		if (!history.data || range !== '1h') return history.data;
		const end = history.data.at(-1)?.[0] ?? 0;
		const from = Date.now() - 3_600_000;
		return [...history.data, ...tail.filter((r) => r[0] > end)].filter((r) => r[0] >= from);
	}, [history.data, range, tail]);
	return { ...history, data: rows };
}

export function Overview({ server: s }: { server: ServerView }) {
	const [range, setRange] = useState<MetricsRange>('1h');
	const rows = useRows(s, range);
	const m = s.sample;
	return (
		<div className="grid items-start gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_320px]">
			<div className="min-w-0">
				<div className="mb-3">
					<Tabs label="Time range" value={range} onChange={setRange} options={[['1h', '1 hour'], ['24h', '24 hours'], ['30d', '30 days']]} />
				</div>
				<Loader load={rows}>
					{(data) =>
						data.length < 2 ? (
							<div className="panel">
								<Empty>Charts appear once there is some history.</Empty>
							</div>
						) : (
							<div className="grid gap-3 lg:grid-cols-2">
								<Chart title="CPU" rows={data} series={cpu} format={percent} max={100} />
								<Chart title="Memory" rows={data} series={mem} format={percent} max={100} />
								<Chart title="Load" rows={data} series={load} format={plain} />
								<Chart title="Network" rows={data} series={net} format={perSecond} />
							</div>
						)
					}
				</Loader>
			</div>
			<div className="flex min-w-0 flex-col gap-3">
				{((s.failedUnits?.length ?? 0) > 0 || (s.updates ?? 0) > 0) && (
					<Section title="Needs attention">
						<ul className="px-3 py-2">
							{s.failedUnits?.map((u) => (
								<li key={u} className="truncate">
									<Link href={`/servers/${s.id}/services?unit=${encodeURIComponent(u)}`} className="link">
										{u}
									</Link>{' '}
									<span className="text-muted">failed</span>
								</li>
							))}
							{(s.updates ?? 0) > 0 && (
								<li>
									<Link href={`/servers/${s.id}/system`} className="link">
										{plural(s.updates!, 'package update')}
									</Link>
								</li>
							)}
						</ul>
					</Section>
				)}
				{m && (
					<Section title="Now">
						<Facts
							items={[
								['Memory', `${bytes(m.memUsed)} of ${bytes(m.memTotal)}`],
								['Swap', m.swapTotal ? `${bytes(m.swapUsed)} of ${bytes(m.swapTotal)}` : 'None'],
								['Load', m.load.map((l) => l.toFixed(2)).join('  ')],
								['Uptime', duration(m.uptime * 1000)],
								['Answer time', `${m.rtt} ms`],
							]}
						/>
					</Section>
				)}
				{m && m.disks.length > 0 && (
					<Section title="Disks">
						<ul className="flex flex-col gap-2.5 p-3">
							{m.disks.map((d) => (
								<li key={d.mount}>
									<div className="flex items-baseline gap-2">
										<span className="truncate" title={d.device}>
											{d.mount}
										</span>
										<span className="ml-auto text-xs text-muted">
											{bytes(d.used)} of {bytes(d.total)}
										</span>
										<Level value={d.pct} />
									</div>
									<div className="mt-1 h-1 overflow-hidden rounded bg-line" aria-hidden>
										<div className={`h-full transition-[width] duration-500 ${d.pct >= 95 ? 'bg-crit' : d.pct >= 85 ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${d.pct}%` }} />
									</div>
								</li>
							))}
						</ul>
					</Section>
				)}
				{s.caps && (
					<Section title="System">
						<Facts
							items={[
								['Host name', s.caps.hostname],
								['Distribution', s.caps.distro],
								['Kernel', s.caps.kernel],
								['Processor', `${plural(s.caps.cpus, 'core')}, ${s.caps.arch}`],
								['Root access', { root: 'Logs in as root', nopasswd: 'sudo without a password', password: 'sudo with a password', none: 'None' }[s.caps.sudo]],
								...(m ? ([['Last sample', shortDate(m.ts)]] as [string, string][]) : []),
							]}
						/>
					</Section>
				)}
			</div>
		</div>
	);
}

const Facts = ({ items }: { items: [string, string][] }) => (
	<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 px-3 py-2.5">
		{items.map(([k, v]) => (
			<div key={k} className="contents">
				<dt className="text-muted">{k}</dt>
				<dd className="text-right break-words">{v}</dd>
			</div>
		))}
	</dl>
);

import { CircleAlert, X } from 'lucide-react';
import { useState } from 'react';
import type { ServerView, Service, ServiceAction } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { Link, navigate, useLocation } from '../lib/router.tsx';
import { confirm } from '../ui/dialogs.tsx';
import { Empty, Loader, rowKeys, Section, Tabs } from '../ui/ui.tsx';

type Filter = 'running' | 'failed' | 'all';

export function Services({ server: s }: { server: ServerView }) {
	const load = useLoad<Service[]>(`/servers/${s.id}/services`, 10_000);
	const { searchParams } = useLocation();
	const selected = searchParams.get('unit');
	const [filter, setFilter] = useState<Filter>(selected ? 'all' : 'running');
	const [query, setQuery] = useState('');
	const base = `/servers/${s.id}/services`;
	return (
		<div className={`grid h-full ${selected ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : ''}`}>
			<div className="flex min-h-0 min-w-0 flex-col p-3">
				<div className="mb-3 flex gap-2">
					<Tabs label="Show" value={filter} onChange={setFilter} options={[['running', 'Running'], ['failed', 'Failed'], ['all', 'All']]} />
					<input className="input max-w-60" type="search" placeholder="Filter services" aria-label="Filter services" value={query} onChange={(e) => setQuery(e.target.value)} />
				</div>
				<div className="panel min-h-0 overflow-auto">
					<Loader load={load} serverId={s.id}>
						{(all) => {
							const rows = all.filter(
								(u) => (filter === 'all' || (filter === 'failed' ? u.active === 'failed' : u.active === 'active' || u.active === 'failed')) && `${u.unit} ${u.description}`.toLowerCase().includes(query.toLowerCase()),
							);
							return rows.length ? (
								<table className="grid-table" onKeyDown={rowKeys}>
									<thead>
										<tr>
											<th>Service</th>
											<th>State</th>
											<th>At boot</th>
											<th className="wide max-lg:hidden">Description</th>
										</tr>
									</thead>
									<tbody>
										{rows.map((u) => (
											<tr key={u.unit} aria-selected={u.unit === selected}>
												<td>
													<Link data-row href={`${base}?unit=${encodeURIComponent(u.unit)}`} className={`font-medium hover:text-accent ${u.unit === selected ? 'text-accent' : ''}`}>
														{u.unit.replace(/\.service$/, '')}
													</Link>
												</td>
												<td>
													<UnitState unit={u} />
												</td>
												<td className="text-muted">{u.enabled}</td>
												<td className="wide text-muted max-lg:hidden">{u.description}</td>
											</tr>
										))}
									</tbody>
								</table>
							) : (
								<Empty>{filter === 'failed' ? 'No failed services' : 'Nothing matches'}</Empty>
							);
						}}
					</Loader>
				</div>
			</div>
			{selected && <Detail key={selected} server={s} unit={selected} info={load.data?.find((u) => u.unit === selected)} changed={load.reload} close={() => navigate(base)} />}
		</div>
	);
}

const UnitState = ({ unit: u }: { unit: Service }) =>
	u.active === 'failed' ? (
		<span className="inline-flex items-center gap-1 text-crit">
			<CircleAlert size={12} /> failed
		</span>
	) : (
		<span className={u.active === 'active' ? '' : 'text-muted'}>{u.sub}</span>
	);

function Detail({ server: s, unit, info, changed, close }: { server: ServerView; unit: string; info: Service | undefined; changed: () => void; close: () => void }) {
	const path = `/servers/${s.id}/services/${encodeURIComponent(unit)}`;
	const load = useLoad<{ file: string; status: string }>(path);
	const [busy, setBusy] = useState(false);
	const act = async (action: ServiceAction) => {
		// losing sshd or the network also loses the way to start them again
		const risky = /^(ssh|sshd|systemd-networkd|NetworkManager|networking|tailscaled)\./.test(unit) && (action === 'stop' || action === 'disable');
		if (risky && !(await confirm({ title: `${action === 'stop' ? 'Stop' : 'Disable'} ${unit}?`, body: 'Wyvern reaches this server through it. You may lose access.', action: action === 'stop' ? 'Stop' : 'Disable', danger: true }))) return;
		setBusy(true);
		await attempt(() => api.post(path, { action }), `${action} ${unit}: done`);
		setBusy(false);
		changed();
		void load.reload();
	};
	const running = info?.active === 'active' || info?.active === 'activating';
	const enabled = info?.enabled === 'enabled';
	const can = s.caps?.sudo !== 'none';
	return (
		<div className="min-h-0 min-w-0 overflow-auto p-3 lg:pl-0">
			<Section
				title={unit}
				actions={
					<button type="button" className="btn btn-ghost btn-icon" onClick={close} aria-label="Close details">
						<X size={14} />
					</button>
				}
			>
				<div className="flex flex-wrap gap-2 border-b border-line p-3">
					{can &&
						(
							[
								[running ? 'restart' : 'start', running ? 'Restart' : 'Start'],
								...(running ? [['stop', 'Stop']] : []),
								...(info?.enabled === 'enabled' || info?.enabled === 'disabled' ? [[enabled ? 'disable' : 'enable', enabled ? 'Disable at boot' : 'Enable at boot']] : []),
							] as [ServiceAction, string][]
						).map(([action, label]) => (
							<button key={action} type="button" className="btn" disabled={busy} onClick={() => act(action)}>
								{label}
							</button>
						))}
					<Link className="btn btn-ghost" href={`/servers/${s.id}/logs?unit=${encodeURIComponent(unit)}`}>
						Follow logs
					</Link>
					{!can && <span className="self-center text-muted">{s.user} cannot use sudo here, so services are read-only.</span>}
				</div>
				<Loader load={load} serverId={s.id}>
					{(d) => (
						<>
							<pre className="overflow-x-auto border-b border-line p-3 font-mono text-xs">{d.status}</pre>
							<h3 className="px-3 pt-3 font-medium">Unit file</h3>
							<pre className="overflow-x-auto p-3 font-mono text-xs text-muted">{d.file}</pre>
						</>
					)}
				</Loader>
			</Section>
		</div>
	);
}

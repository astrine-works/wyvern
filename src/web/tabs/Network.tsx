import { CircleAlert, X } from 'lucide-react';
import { useMemo } from 'react';
import type { CertStatus, Listener, ServerView, Tunnel } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { ago, plural, shortDate } from '../lib/format.ts';
import { notOurs } from '../lib/router.tsx';
import { useStore } from '../lib/store.ts';
import { DialogForm, Field, prompt, showDialog, toast } from '../ui/dialogs.tsx';
import { Empty, Loader, Section } from '../ui/ui.tsx';

export function Network({ server: s }: { server: ServerView }) {
	const load = useLoad<Listener[]>(`/servers/${s.id}/listeners`, 15_000);
	const all = useStore((x) => x.tunnels);
	const tunnels = useMemo(() => all.filter((t) => t.serverId === s.id), [all, s.id]);

	const open = (host = '127.0.0.1', port?: number) =>
		showDialog((close) => (
			<DialogForm
				title="Open a tunnel"
				submit="Open"
				onCancel={() => close()}
				onSubmit={async (d) => {
					const local = String(d.get('local'));
					const t = await api.post<Tunnel>(`/servers/${s.id}/tunnels`, { host: d.get('host'), port: Number(d.get('port')), ...(local ? { localPort: Number(local) } : {}) });
					toast(`Port ${t.localPort} on the panel's machine now leads to ${t.host}:${t.port}`);
					close();
				}}
			>
				<p className="text-muted">Opens a port on the machine that runs Wyvern, reachable only from that machine.</p>
				<div className="grid grid-cols-[minmax(0,1fr)_100px] gap-3">
					<Field label={`Address, as seen from ${s.name}`}>
						<input name="host" className="input" defaultValue={host} required />
					</Field>
					<Field label="Port">
						<input name="port" type="number" min={1} max={65535} className="input" defaultValue={port} required />
					</Field>
				</div>
				<Field label="Local port" hint="Leave empty for any free port.">
					<input name="local" type="number" min={1024} max={65535} className="input" />
				</Field>
			</DialogForm>
		));
	const saveCerts = (targets: string[]) => attempt(() => api.put(`/servers/${s.id}/certs`, { targets }));
	const addCert = async () => {
		const name = await prompt({ title: 'Watch a certificate', label: 'Name', action: 'Watch', hint: `A host name, or name:port. ${s.name} connects to it, so private services work too.` });
		if (name) await saveCerts([...s.certs.map((c) => c.target), name]);
	};

	return (
		<div className="grid items-start gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_380px]">
			<Section title="Listening ports">
				<Loader load={load} serverId={s.id}>
					{(list) =>
						list.length ? (
							<div className="overflow-x-auto">
								<table className="grid-table">
									<thead>
										<tr>
											<th className="num">Port</th>
											<th>Protocol</th>
											<th>Address</th>
											<th className="wide">Process</th>
											<th>
												<span className="sr-only">Actions</span>
											</th>
										</tr>
									</thead>
									<tbody>
										{list.map((l) => (
											<tr key={`${l.proto} ${l.address} ${l.port}`}>
												<td className="num font-medium">{l.port}</td>
												<td className="text-muted">{l.proto}</td>
												<td className="text-muted">{['0.0.0.0', '::', '*'].includes(l.address) ? 'all' : l.address}</td>
												<td className="wide">{l.process ?? <span className="text-muted">{s.caps?.sudo === 'password' ? 'needs sudo to see' : ''}</span>}</td>
												<td>
													{l.proto === 'tcp' && (
														<button type="button" className="btn btn-ghost" onClick={() => open(/^(0\.0\.0\.0|::1?|\*|127\..*)$/.test(l.address) ? '127.0.0.1' : l.address.replace(/%.*/, ''), l.port)}>
															Tunnel
														</button>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						) : (
							<Empty>Nothing is listening</Empty>
						)
					}
				</Loader>
			</Section>
			<div className="flex min-w-0 flex-col gap-3">
				<Section
					title="Tunnels"
					actions={
						<button type="button" className="btn" onClick={() => open()}>
							Open
						</button>
					}
				>
					{tunnels.length ? (
						<ul className="py-1">
							{tunnels.map((t) => (
								<li key={t.id} className="flex items-center gap-2 px-3 py-1">
									<span className="min-w-0 flex-1 truncate">
										<a className="link" href={`http://${notOurs('127.0.0.1')}:${t.localPort}`} target="_blank" rel="noreferrer">
											{notOurs('127.0.0.1')}:{t.localPort}
										</a>{' '}
										<span className="text-muted">
											to {t.host}:{t.port}
											{t.connections > 0 && `, ${plural(t.connections, 'connection')}`}
										</span>
									</span>
									<button type="button" className="btn btn-ghost btn-icon" aria-label={`Close the tunnel on port ${t.localPort}`} onClick={() => attempt(() => api.delete(`/tunnels/${t.id}`))}>
										<X size={13} />
									</button>
								</li>
							))}
						</ul>
					) : (
						<p className="px-3 py-3 text-muted">Reach a port on this server without exposing it. Tunnels close when Wyvern stops.</p>
					)}
				</Section>
				<Section
					title="Certificates"
					actions={
						<button type="button" className="btn" onClick={addCert}>
							Watch
						</button>
					}
				>
					{s.certs.length ? (
						<ul className="py-1">
							{s.certs.map((c) => (
								<li key={c.target} className="flex items-center gap-2 px-3 py-1">
									<span className="min-w-0 flex-1">
										<span className="block truncate">{c.target}</span>
										<Expiry cert={c} />
									</span>
									<button type="button" className="btn btn-ghost btn-icon" aria-label={`Stop watching ${c.target}`} onClick={() => saveCerts(s.certs.filter((x) => x !== c).map((x) => x.target))}>
										<X size={13} />
									</button>
								</li>
							))}
						</ul>
					) : (
						<p className="px-3 py-3 text-muted">Get an alert before a TLS certificate runs out.</p>
					)}
				</Section>
			</div>
		</div>
	);
}

function Expiry({ cert: c }: { cert: CertStatus }) {
	if (!c.checked) return <span className="text-xs text-muted">Checking</span>;
	if (c.error) {
		return (
			<span className="flex items-center gap-1 text-xs text-crit">
				<CircleAlert size={12} /> {c.error}
			</span>
		);
	}
	const days = Math.floor((c.expires! - Date.now()) / 86_400_000);
	return (
		<span className={`text-xs ${days < 0 ? 'text-crit' : days < 14 ? 'text-warn' : 'text-muted'}`} title={shortDate(c.expires!)}>
			{days < 0 ? `Expired ${ago(c.expires!)}` : `${plural(days, 'day')} left`}
			{c.issuer && <span className="text-muted">, {c.issuer}</span>}
		</span>
	);
}

import { useMemo, useState } from 'react';
import type { Container, ContainerAction, ContainerStats, ServerView } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { Link } from '../lib/router.tsx';
import { confirm } from '../ui/dialogs.tsx';
import { Empty, Loader, Section } from '../ui/ui.tsx';

export function Containers({ server: s }: { server: ServerView }) {
	const load = useLoad<Container[]>(`/servers/${s.id}/containers`, 5_000);
	const stats = useLoad<ContainerStats[]>(load.data?.some((c) => c.state === 'running') ? `/servers/${s.id}/containers/stats` : null, 5_000);
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const usage = useMemo(() => new Map(stats.data?.map((x) => [x.id, x])), [stats.data]);

	const act = async (list: Container[], action: ContainerAction, label: string) => {
		if (action === 'remove' && !(await confirm({ title: `Remove ${label}?`, body: 'Data that is not in a volume is lost.', action: 'Remove', danger: true }))) return;
		const ids = list.map((c) => c.id);
		setBusy(new Set(ids));
		await attempt(() => api.post(`/servers/${s.id}/containers`, { ids, action, label }), `${action} ${label}: done`);
		setBusy(new Set());
		void load.reload();
	};
	return (
		<div className="flex flex-col gap-3 p-3">
			<Loader load={load} serverId={s.id}>
				{(all) => {
					if (!all.length) return <Empty>No containers on this server</Empty>;
					const projects = [...new Set(all.map((c) => c.project))].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
					return projects.map((project) => {
						const list = all.filter((c) => c.project === project);
						const running = list.filter((c) => c.state === 'running');
						return (
							<Section
								key={project ?? ''}
								title={
									<>
										{project ?? (projects.length > 1 ? 'Other containers' : 'Containers')}
										<span className="ml-2 font-normal text-muted">
											{running.length} of {list.length} running
										</span>
									</>
								}
								actions={
									project && (
										<>
											{running.length < list.length && (
												<button type="button" className="btn" onClick={() => act(list, 'start', project)}>
													Start all
												</button>
											)}
											{running.length > 0 && (
												<>
													<button type="button" className="btn" onClick={() => act(running, 'restart', project)}>
														Restart
													</button>
													<button type="button" className="btn" onClick={() => act(running, 'stop', project)}>
														Stop
													</button>
												</>
											)}
										</>
									)
								}
							>
								<div className="overflow-x-auto">
									<table className="grid-table">
										<thead>
											<tr>
												<th>Name</th>
												<th>Status</th>
												<th className="num">CPU</th>
												<th className="num">Memory</th>
												<th className="wide">Image</th>
												<th>
													<span className="sr-only">Actions</span>
												</th>
											</tr>
										</thead>
										<tbody>
											{list.map((c) => {
												const on = c.state === 'running';
												const u = usage.get(c.id);
												const off = busy.has(c.id);
												return (
													<tr key={c.id}>
														<td className="font-medium" title={c.ports}>
															{c.service ?? c.name}
														</td>
														<td className={on ? '' : 'text-muted'}>{c.status}</td>
														<td className="num">{on && u?.cpu}</td>
														<td className="num">{on && u?.mem}</td>
														<td className="wide text-muted" title={c.image}>
															{c.image}
														</td>
														<td>
															<span className="flex justify-end">
																{on ? (
																	<>
																		<Link className="btn btn-ghost" href={`/servers/${s.id}/terminal?container=${c.id}&name=${encodeURIComponent(c.name)}`}>
																			Shell
																		</Link>
																		<button type="button" className="btn btn-ghost" disabled={off} onClick={() => act([c], 'restart', c.name)}>
																			Restart
																		</button>
																		<button type="button" className="btn btn-ghost" disabled={off} onClick={() => act([c], 'stop', c.name)}>
																			Stop
																		</button>
																	</>
																) : (
																	<>
																		<button type="button" className="btn btn-ghost" disabled={off} onClick={() => act([c], c.state === 'paused' ? 'unpause' : 'start', c.name)}>
																			{c.state === 'paused' ? 'Continue' : 'Start'}
																		</button>
																		<button type="button" className="btn btn-ghost" disabled={off} onClick={() => act([c], 'remove', c.name)}>
																			Remove
																		</button>
																	</>
																)}
																<Link className="btn btn-ghost" href={`/servers/${s.id}/logs?container=${c.id}&name=${encodeURIComponent(c.name)}`}>
																	Logs
																</Link>
															</span>
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>
							</Section>
						);
					});
				}}
			</Loader>
		</div>
	);
}

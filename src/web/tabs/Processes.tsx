import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import type { Process, ServerView, Signal } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { bytes } from '../lib/format.ts';
import { DialogForm, Field, showDialog } from '../ui/dialogs.tsx';
import { Empty, Loader, rowKeys } from '../ui/ui.tsx';

type Key = 'pid' | 'user' | 'cpu' | 'rss' | 'nice' | 'command';
const columns: [Key, string, boolean][] = [
	['pid', 'PID', true],
	['user', 'User', false],
	['cpu', 'CPU', true],
	['rss', 'Memory', true],
	['nice', 'Nice', true],
	['command', 'Command', false],
];
const signalNames: [Signal, string][] = [
	['TERM', 'TERM: ask it to stop'],
	['KILL', 'KILL: stop it now, without cleanup'],
	['HUP', 'HUP: often reloads configuration'],
	['INT', 'INT: like Ctrl C'],
	['STOP', 'STOP: freeze'],
	['CONT', 'CONT: continue after STOP'],
	['USR1', 'USR1'],
	['USR2', 'USR2'],
];

export function Processes({ server: s }: { server: ServerView }) {
	const load = useLoad<Process[]>(`/servers/${s.id}/processes`, 3_000);
	const [sort, setSort] = useState<{ key: Key; down: boolean }>({ key: 'cpu', down: true });
	const [query, setQuery] = useState('');
	const [kernel, setKernel] = useState(false);

	const open = (p: Process) =>
		showDialog((close) => (
			<DialogForm
				title={`${p.command.split(' ')[0]!.split('/').at(-1)} (${p.pid})`}
				submit="Apply"
				danger
				onCancel={() => close()}
				onSubmit={async (d) => {
					const target = { pid: p.pid, started: p.started, user: p.user };
					const nice = Number(d.get('nice'));
					if (nice !== p.nice) await api.post(`/servers/${s.id}/processes/renice`, { ...target, from: p.nice, to: nice });
					if (d.get('signal')) await api.post(`/servers/${s.id}/processes/signal`, { ...target, signal: d.get('signal'), command: p.command });
					close();
					void attempt(load.reload);
				}}
			>
				<p className="font-mono text-xs break-all text-muted">{p.command.slice(0, 600)}</p>
				<Field label="Send a signal">
					<select name="signal" className="input" defaultValue="TERM">
						<option value="">None</option>
						{signalNames.map(([v, label]) => (
							<option key={v} value={v}>
								{label}
							</option>
						))}
					</select>
				</Field>
				<Field label="Nice value" hint="From -20, most urgent, to 19. Lowering it needs root.">
					<input name="nice" type="number" min={-20} max={19} className="input" defaultValue={p.nice} required />
				</Field>
			</DialogForm>
		));

	return (
		<div className="flex h-full flex-col p-3">
			<div className="mb-3 flex items-center gap-4">
				<input className="input max-w-60" type="search" placeholder="Filter processes" aria-label="Filter processes" value={query} onChange={(e) => setQuery(e.target.value)} />
				<label className="flex items-center gap-2 text-muted">
					<input type="checkbox" checked={kernel} onChange={(e) => setKernel(e.target.checked)} /> Kernel threads
				</label>
			</div>
			<div className="panel min-h-0 overflow-auto">
				<Loader load={load} serverId={s.id}>
					{(all) => {
						const q = query.toLowerCase();
						const rows = all.filter((p) => (kernel || (p.ppid !== 2 && p.pid !== 2)) && `${p.pid} ${p.user} ${p.command}`.toLowerCase().includes(q));
						rows.sort((a, b) => {
							const [x, y] = [a[sort.key] ?? -1, b[sort.key] ?? -1];
							const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
							return (sort.down ? -order : order) || a.pid - b.pid;
						});
						return rows.length ? (
							<table className="grid-table" onKeyDown={rowKeys}>
								<thead>
									<tr>
										{columns.map(([key, label, num]) => (
											<th key={key} className={num ? 'num' : key === 'command' ? 'wide' : ''} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : 'none'}>
												<button type="button" className="inline-flex items-center gap-1 hover:text-fg" onClick={() => setSort({ key, down: sort.key === key ? !sort.down : num })}>
													{label}
													{sort.key === key && (sort.down ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
												</button>
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{rows.slice(0, 500).map((p) => (
										<tr key={`${p.pid}:${p.started}`}>
											<td className="num text-muted">{p.pid}</td>
											<td>{p.user}</td>
											<td className="num">{p.cpu === null ? '' : `${p.cpu.toFixed(1)}%`}</td>
											<td className="num">{bytes(p.rss)}</td>
											<td className="num text-muted">{p.nice}</td>
											<td className="wide">
												<button type="button" data-row className="max-w-full truncate text-left align-middle font-mono text-xs hover:text-accent" onClick={() => open(p)} title="Signal or change priority">
													{p.command}
												</button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						) : (
							<Empty>Nothing matches</Empty>
						);
					}}
				</Loader>
			</div>
		</div>
	);
}

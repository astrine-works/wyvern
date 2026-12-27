import { Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import type { Firewall, Run, ServerView, SystemInfo, Update } from '../../shared/api.ts';
import { api, attempt, type Loaded, useLoad } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { confirm } from '../ui/dialogs.tsx';
import { RunView } from '../ui/RunView.tsx';
import { Loader, Section, Tag } from '../ui/ui.tsx';

export function SystemTab({ server: s }: { server: ServerView }) {
	const info = useLoad<SystemInfo>(`/servers/${s.id}/system`);
	return (
		<div className="grid items-start gap-3 p-3 xl:grid-cols-2">
			<div className="flex min-w-0 flex-col gap-3">
				{s.caps?.pkg && <Updates server={s} />}
				{s.caps?.ufw && s.caps.sudo !== 'none' && <Ufw server={s} />}
			</div>
			<div className="flex min-w-0 flex-col gap-3">
				<Loader load={info} serverId={s.id}>
					{(d) => (
						<>
							<Accounts info={d} />
							{d.timers.length > 0 && <Timers info={d} />}
							{(s.caps?.crontab || d.cron.length > 0) && <CronJobs server={s} info={d} load={info} />}
						</>
					)}
				</Loader>
			</div>
		</div>
	);
}

function Updates({ server: s }: { server: ServerView }) {
	const load = useLoad<Update[]>(`/servers/${s.id}/updates`);
	const [run, setRun] = useState<string | null>(null);
	const install = async () => {
		if (!(await confirm({ title: `Update ${s.name}?`, body: 'Installs every available package update. Services may restart.', action: 'Update' }))) return;
		const r = await attempt(() => api.post<Run>(`/servers/${s.id}/updates`));
		if (r) setRun(r.id);
	};
	return (
		<Section
			title="Package updates"
			actions={
				s.caps?.sudo !== 'none' && (
					<button type="button" className="btn" onClick={install}>
						Install updates
					</button>
				)
			}
		>
			{s.rebootRequired && <p className="border-b border-line px-3 py-2 text-warn">Reboot to finish earlier updates.</p>}
			{run && (
				<div className="border-b border-line">
					<RunView id={run} compact finished={load.reload} />
				</div>
			)}
			<Loader load={load} serverId={s.id}>
				{(list) =>
					list.length ? (
						<div className="max-h-90 overflow-auto">
							<table className="grid-table">
								<thead>
									<tr>
										<th className="wide">{plural(list.length, 'package')}</th>
										<th>Installed</th>
										<th>Available</th>
									</tr>
								</thead>
								<tbody>
									{list.map((u) => (
										<tr key={u.name}>
											<td className="wide">{u.name}</td>
											<td className="text-muted">{u.from}</td>
											<td>{u.to}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					) : (
						<p className="px-3 py-3 text-muted">Up to date, as of the last time the package index was refreshed.</p>
					)
				}
			</Loader>
		</Section>
	);
}

function Ufw({ server: s }: { server: ServerView }) {
	const path = `/servers/${s.id}/firewall`;
	const load = useLoad<Firewall>(path);
	const act = async (fn: () => Promise<unknown>) => {
		const ok = await attempt(fn);
		void load.reload();
		return ok !== undefined;
	};
	const add = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const form = e.currentTarget;
		const d = new FormData(form);
		const from = String(d.get('from')).trim();
		if (await act(() => api.post(`${path}/rules`, { action: d.get('action'), port: d.get('port'), proto: d.get('proto'), ...(from ? { from } : {}) }))) form.reset();
	};
	const remove = async (r: Firewall['rules'][number]) => {
		if (await confirm({ title: 'Delete this rule?', body: `${r.action} ${r.to} from ${r.from}. If this rule lets SSH in, Wyvern loses access.`, action: 'Delete', danger: true })) await act(() => api.post(`${path}/delete`, r));
	};
	const toggle = async (active: boolean) => {
		const sure = active
			? await confirm({ title: 'Turn the firewall on?', body: 'Wyvern first allows the SSH port it uses. Everything else without a rule is blocked.', action: 'Turn on' })
			: await confirm({ title: 'Turn the firewall off?', body: 'Every open port becomes reachable.', action: 'Turn off', danger: true });
		if (sure) await act(() => api.post(path, { active }));
	};
	return (
		<Section
			title={<>Firewall {load.data && <span className="font-normal text-muted">{load.data.active ? 'on' : 'off'}</span>}</>}
			actions={
				load.data && (
					<button type="button" className="btn" onClick={() => toggle(!load.data!.active)}>
						{load.data.active ? 'Turn off' : 'Turn on'}
					</button>
				)
			}
		>
			<Loader load={load} serverId={s.id}>
				{(f) => (
					<>
						{f.active ? (
							<div className="overflow-x-auto">
								<table className="grid-table">
									<thead>
										<tr>
											<th>To</th>
											<th>Action</th>
											<th className="wide">From</th>
											<th>
												<span className="sr-only">Delete</span>
											</th>
										</tr>
									</thead>
									<tbody>
										{f.rules.map((r) => (
											<tr key={r.n}>
												<td>{r.to}</td>
												<td className="text-muted">{r.action.toLowerCase()}</td>
												<td className="wide text-muted">{r.from}</td>
												<td>
													<button type="button" className="btn btn-ghost btn-icon" aria-label={`Delete rule ${r.n}`} onClick={() => remove(r)}>
														<Trash2 size={13} />
													</button>
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						) : (
							<p className="px-3 py-3 text-muted">Off. ufw shows its rules once it is on.</p>
						)}
						<form onSubmit={add} className="flex flex-wrap gap-2 border-t border-line p-3">
							<select name="action" className="input w-24" aria-label="Action">
								<option value="allow">Allow</option>
								<option value="deny">Deny</option>
								<option value="reject">Reject</option>
								<option value="limit">Limit</option>
							</select>
							<input name="port" className="input w-24" placeholder="Port" aria-label="Port" required />
							<select name="proto" className="input w-20" aria-label="Protocol">
								<option value="tcp">tcp</option>
								<option value="udp">udp</option>
								<option value="any">both</option>
							</select>
							<input name="from" className="input w-40" placeholder="From anywhere" aria-label="From address" />
							<button type="submit" className="btn">
								Add rule
							</button>
						</form>
					</>
				)}
			</Loader>
		</Section>
	);
}

function Accounts({ info }: { info: SystemInfo }) {
	const [all, setAll] = useState(false);
	const people = info.accounts.filter((a) => all || a.uid === 0 || (a.uid >= 1000 && a.uid < 60_000));
	return (
		<Section
			title="Users"
			actions={
				<button type="button" className="btn btn-ghost" onClick={() => setAll(!all)}>
					{all ? 'Hide system users' : 'Show system users'}
				</button>
			}
		>
			<div className="max-h-90 overflow-auto">
				<table className="grid-table">
					<thead>
						<tr>
							<th>Name</th>
							<th className="num">UID</th>
							<th>Shell</th>
							<th className="wide">Groups</th>
						</tr>
					</thead>
					<tbody>
						{people.map((a) => (
							<tr key={a.name}>
								<td title={a.gecos}>{a.name}</td>
								<td className="num text-muted">{a.uid}</td>
								<td className="text-muted">{a.shell}</td>
								<td className="wide">
									<span className="flex gap-1">
										{a.groups.map((g) => (
											<Tag key={g}>{g}</Tag>
										))}
									</span>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</Section>
	);
}

const Timers = ({ info }: { info: SystemInfo }) => (
	<Section title="Timers">
		<div className="overflow-x-auto">
			<table className="grid-table">
				<thead>
					<tr>
						<th className="wide">Starts</th>
						<th>Next</th>
						<th>Last</th>
					</tr>
				</thead>
				<tbody>
					{info.timers.map((t) => (
						<tr key={t.unit}>
							<td className="wide" title={t.unit}>
								{t.activates}
							</td>
							<td className="text-muted">{t.next}</td>
							<td className="text-muted">{t.last ?? 'Never'}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	</Section>
);

function CronJobs({ server: s, info, load }: { server: ServerView; info: SystemInfo; load: Loaded<SystemInfo> }) {
	const [text, setText] = useState(info.crontab);
	return (
		<Section title="Cron">
			{info.cron.length > 0 && (
				<ul className="border-b border-line px-3 py-2 font-mono text-xs">
					{info.cron.map((c) => (
						<li key={`${c.source} ${c.line}`} className="truncate py-0.5" title={c.source}>
							{c.line}
						</li>
					))}
				</ul>
			)}
			{s.caps?.crontab && (
				<form
					className="flex flex-col items-start gap-2 p-3"
					onSubmit={async (e) => {
						e.preventDefault();
						if (await attempt(() => api.put(`/servers/${s.id}/crontab`, { crontab: text }), 'Crontab saved')) void load.reload();
					}}
				>
					<label className="w-full">
						<span className="mb-1 block font-medium">Crontab of {s.user}</span>
						<textarea className="input font-mono text-xs" rows={6} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
					</label>
					<button type="submit" className="btn" disabled={text === info.crontab}>
						Save
					</button>
				</form>
			)}
		</Section>
	);
}

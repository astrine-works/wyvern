import { Pencil, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import type { AlertKind, AlertRule, Channels } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { useStore } from '../lib/store.ts';
import { dismissAlerts } from '../ui/AlertsMenu.tsx';
import { confirm, DialogForm, Field, showDialog } from '../ui/dialogs.tsx';
import { Loader, Section, SeverityIcon, Tag } from '../ui/ui.tsx';

const kinds: Record<AlertKind, { label: string; unit: string | null; standard: number; say: (r: AlertRule) => string }> = {
	offline: { label: 'Server is offline', unit: null, standard: 0, say: () => 'Server is offline' },
	disk: { label: 'Disk is filling up', unit: 'Percent used', standard: 90, say: (r) => `Disk is at ${r.threshold}% or more` },
	memory: { label: 'Memory is high', unit: 'Percent used', standard: 95, say: (r) => `Memory is at ${r.threshold}% or more` },
	load: { label: 'Load is high', unit: 'Load per core', standard: 2, say: (r) => `Load per core is ${r.threshold} or more` },
	unit: { label: 'A systemd unit failed', unit: null, standard: 0, say: () => 'A systemd unit failed' },
	cert: { label: 'A certificate runs out', unit: 'Days left', standard: 14, say: (r) => `A watched certificate has ${r.threshold} days left or fewer` },
};

export function AlertsPage() {
	const rules = useLoad<AlertRule[]>('/alerts/rules');
	const save = async (r: Omit<AlertRule, 'id'>, id?: number) => {
		await (id ? api.put(`/alerts/rules/${id}`, r) : api.post('/alerts/rules', r));
		await rules.reload();
	};
	const edit = (r?: AlertRule) => showDialog((close) => <RuleForm rule={r} save={(n) => save(n, r?.id)} close={close} />);
	return (
		<div className="mx-auto flex max-w-190 flex-col gap-3 p-3">
			<Section
				title="Alert rules"
				actions={
					<button type="button" className="btn" onClick={() => edit()}>
						<Plus size={13} /> Add
					</button>
				}
			>
				<Loader load={rules}>
					{(list) => (
						<ul className="py-1">
							{list.map((r) => (
								<li key={r.id} className="flex items-center gap-3 px-3 py-1.5">
									<input type="checkbox" checked={r.enabled} aria-label={`${kinds[r.kind].say(r)}: on`} onChange={() => attempt(() => save({ ...r, enabled: !r.enabled }, r.id))} />
									<span className={r.enabled ? '' : 'text-muted'}>
										{kinds[r.kind].say(r)}
										{r.minutes > 0 && ` for ${r.minutes} min`}
									</span>
									{r.tag && <Tag>{r.tag}</Tag>}
									<span className="ml-auto flex">
										<button type="button" className="btn btn-ghost btn-icon" aria-label="Edit rule" onClick={() => edit(r)}>
											<Pencil size={13} />
										</button>
										<button
											type="button"
											className="btn btn-ghost btn-icon"
											aria-label="Delete rule"
											onClick={async () => {
												if (!(await confirm({ title: 'Delete this rule?', body: kinds[r.kind].say(r), action: 'Delete', danger: true }))) return;
												await attempt(() => api.delete(`/alerts/rules/${r.id}`));
												void rules.reload();
											}}
										>
											<Trash2 size={13} />
										</button>
									</span>
								</li>
							))}
							{!list.length && <li className="px-3 py-2 text-muted">No rules, so nothing alerts except a refused login or a changed host key.</li>}
						</ul>
					)}
				</Loader>
			</Section>
			<Destinations />
			<Dismissed />
			<p className="px-1 text-muted">Alerts are only sent while Wyvern is running. It cannot tell you that its own machine went down.</p>
		</div>
	);
}

function Dismissed() {
	const alerts = useStore((s) => s.alerts).filter((a) => a.dismissed);
	if (!alerts.length) return null;
	return (
		<Section
			title="Dismissed"
			actions={
				<button type="button" className="btn btn-ghost" onClick={() => dismissAlerts(alerts, false)}>
					Restore all
				</button>
			}
		>
			<ul className="py-1">
				{alerts.map((a) => (
					<li key={a.key} className="enter flex items-center gap-2 px-3 py-1">
						<SeverityIcon severity={a.severity} />
						<span className="font-medium">{a.serverName}</span>
						<span className="min-w-0 truncate text-muted">{a.message}</span>
						<button type="button" className="btn btn-ghost ml-auto" aria-label={`Restore ${a.serverName} ${a.message}`} onClick={() => dismissAlerts([a], false)}>
							Restore
						</button>
					</li>
				))}
			</ul>
			<p className="border-t border-line px-3 py-2 text-xs text-muted">Each stays hidden until it clears. If it comes back or gets worse, you are alerted again.</p>
		</Section>
	);
}

function RuleForm({ rule, save, close }: { rule?: AlertRule; save: (r: Omit<AlertRule, 'id'>) => Promise<void>; close: () => void }) {
	const [kind, setKind] = useState<AlertKind>(rule?.kind ?? 'disk');
	const { unit, standard } = kinds[kind];
	return (
		<DialogForm
			title={rule ? 'Edit rule' : 'Add a rule'}
			submit="Save"
			onCancel={close}
			onSubmit={async (d) => {
				const tag = String(d.get('tag')).trim();
				await save({ kind, threshold: Number(d.get('threshold') ?? 0), minutes: Number(d.get('minutes')), tag: tag || null, enabled: rule?.enabled ?? true });
				close();
			}}
		>
			<Field label="When">
				<select className="input" value={kind} onChange={(e) => setKind(e.target.value as AlertKind)}>
					{Object.entries(kinds).map(([k, v]) => (
						<option key={k} value={k}>
							{v.label}
						</option>
					))}
				</select>
			</Field>
			{unit && (
				<Field label={unit}>
					<input key={kind} name="threshold" type="number" min={kind === 'load' ? 1 : 0} max={kind === 'disk' || kind === 'memory' ? 100 : 1000} className="input" defaultValue={rule?.kind === kind ? rule.threshold : standard} required />
				</Field>
			)}
			<Field label="For at least this many minutes" hint="0 alerts at once.">
				<input name="minutes" type="number" min={0} max={1440} className="input" defaultValue={rule?.minutes ?? 0} required />
			</Field>
			<Field label="Only servers with this tag" hint="Leave empty for all servers.">
				<input name="tag" className="input" defaultValue={rule?.tag ?? ''} />
			</Field>
		</DialogForm>
	);
}

const targets: [keyof Channels, string, string][] = [
	['discord', 'Discord', 'https://discord.com/api/webhooks/...'],
	['ntfy', 'ntfy', 'https://ntfy.sh/your-secret-topic'],
	['webhook', 'Webhook', 'https://example.com/hook'],
];

function Destinations() {
	const load = useLoad<Channels>('/alerts/channels');
	const [values, setValues] = useState<Channels | null>(null);
	useEffect(() => {
		if (load.data) setValues(load.data);
	}, [load.data]);
	const submit = async (e: FormEvent) => {
		e.preventDefault();
		await attempt(() => api.put('/alerts/channels', values), 'Saved');
		void load.reload();
	};
	return (
		<Section title="Where alerts go">
			<Loader load={load}>
				{() =>
					values && (
						<form onSubmit={submit} className="flex flex-col gap-3 p-3">
							{targets.map(([k, label, placeholder]) => (
								<div key={k} className="flex items-end gap-2">
									<div className="flex-1">
										<Field label={label}>
											<input type="url" className="input" placeholder={placeholder} value={values[k]} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />
										</Field>
									</div>
									<button type="button" className="btn h-7.5" disabled={!values[k]} onClick={() => attempt(() => api.post('/alerts/test', { kind: k, url: values[k] }), `Sent to ${label}`)}>
										Test
									</button>
								</div>
							))}
							<button type="submit" className="btn btn-primary self-start">
								Save
							</button>
						</form>
					)
				}
			</Loader>
		</Section>
	);
}

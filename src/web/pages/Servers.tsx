import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { ServerView } from '../../shared/api.ts';
import { api, attempt } from '../lib/api.ts';
import { Link } from '../lib/router.tsx';
import { useStore } from '../lib/store.ts';
import { confirm, DialogForm, showDialog } from '../ui/dialogs.tsx';
import { Empty, rowKeys, StateLine, Tag } from '../ui/ui.tsx';
import { readServer, ServerFields } from './AddServer.tsx';

export async function editServer(s: ServerView) {
	await showDialog((close) => (
		<DialogForm
			title={`Edit ${s.name}`}
			submit="Save"
			onCancel={() => close()}
			onSubmit={async (d) => {
				await api.put(`/servers/${s.id}`, readServer(d));
				close();
			}}
		>
			<ServerFields server={s} />
		</DialogForm>
	));
}
export async function removeServer(s: ServerView): Promise<boolean> {
	const sure = await confirm({
		title: `Remove ${s.name}?`,
		body: 'Wyvern forgets this server, its key and its metrics. The public key stays in authorized_keys on the server until you delete it there.',
		action: 'Remove',
		danger: true,
	});
	return sure && (await attempt(() => api.delete(`/servers/${s.id}`), `Removed ${s.name}`)) !== undefined;
}

export function Servers() {
	const servers = useStore((s) => s.servers);
	return (
		<div className="p-3">
			<div className="mb-3 flex items-center px-1">
				<h1 className="text-base font-semibold">Servers</h1>
				<Link href="/servers/new" className="btn btn-primary ml-auto">
					<Plus size={14} /> Add a server
				</Link>
			</div>
			<div className="panel overflow-x-auto">
				<table className="grid-table" onKeyDown={rowKeys}>
					<thead>
						<tr>
							<th>Name</th>
							<th className="wide">Status</th>
							<th>Address</th>
							<th>System</th>
							<th>Tags</th>
							<th>
								<span className="sr-only">Actions</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{servers.map((s) => (
							<tr key={s.id}>
								<td>
									<Link href={`/servers/${s.id}`} data-row className="font-medium hover:text-accent">
										{s.name}
									</Link>
								</td>
								<td className="wide">
									<StateLine server={s} />
								</td>
								<td className="text-muted">
									{s.user}@{s.host}
									{s.port !== 22 && `:${s.port}`}
									{s.jumpId && ` through ${servers.find((j) => j.id === s.jumpId)?.name}`}
								</td>
								<td className="text-muted">{s.caps?.distro}</td>
								<td>
									<span className="flex gap-1">
										{s.tags.map((t) => (
											<Tag key={t}>{t}</Tag>
										))}
									</span>
								</td>
								<td>
									<span className="flex justify-end">
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Edit ${s.name}`} title="Edit" onClick={() => editServer(s)}>
											<Pencil size={13} />
										</button>
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => removeServer(s)}>
											<Trash2 size={13} />
										</button>
									</span>
								</td>
							</tr>
						))}
					</tbody>
				</table>
				{!servers.length && <Empty>No servers yet</Empty>}
			</div>
		</div>
	);
}

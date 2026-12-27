import { CircleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AuditEntry } from '../../shared/api.ts';
import { api, attempt } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { onEvent, useStore } from '../lib/store.ts';
import { Empty, Spinner } from '../ui/ui.tsx';

const verbs: Record<string, string> = {
	setup: 'Set up the panel',
	login: 'Logged in',
	logout: 'Logged out',
	reauth: 'Confirmed password',
	'password.change': 'Changed the password',
	'session.revoke': 'Ended a session',
	'server.add': 'Added server',
	'server.edit': 'Edited server',
	'server.remove': 'Removed server',
	'hostkey.confirm': 'Confirmed host key',
	'key.install': 'Installed the key',
	'key.export': 'Exported the private key',
	'sudo.unlock': 'Unlocked sudo',
	'terminal.open': 'Opened terminal',
	'process.signal': 'Sent',
	'process.renice': 'Changed priority of',
	'file.save': 'Saved',
	'file.create': 'Created',
	'file.mkdir': 'Created directory',
	'file.rename': 'Renamed',
	'file.chmod': 'Set mode',
	'file.delete': 'Deleted',
	'file.upload': 'Uploaded',
	'file.download': 'Downloaded',
	'crontab.save': 'Saved the crontab',
	'power.reboot': 'Rebooted',
	'power.poweroff': 'Shut down',
	'updates.install': 'Installed updates',
	'firewall.enable': 'Turned the firewall on',
	'firewall.disable': 'Turned the firewall off',
	'firewall.add': 'Added firewall rule',
	'firewall.delete': 'Deleted firewall rule',
	'tunnel.open': 'Opened tunnel to',
	'tunnel.close': 'Closed tunnel to',
	'certs.watch': 'Watching certificates',
	'snippet.add': 'Added snippet',
	'snippet.edit': 'Edited snippet',
	'snippet.remove': 'Removed snippet',
	run: 'Ran',
	'run.cancel': 'Cancelled',
	'alert.add': 'Added alert rule',
	'alert.edit': 'Edited alert rule',
	'alert.remove': 'Removed alert rule',
	'alert.channels': 'Changed alert channels',
	'alert.test': 'Sent a test alert to',
	'alert.dismiss': 'Dismissed alert',
	'alert.restore': 'Restored alert',
	'site.install': 'Installed web server',
	'site.save': 'Changed site',
	'site.add': 'Added site',
	'site.enable': 'Turned on site',
	'site.disable': 'Turned off site',
	'site.remove': 'Removed site',
	'site.setup': 'Set up a folder for sites in',
	'site.certificate': 'Got a certificate for',
	'repo.add': 'Added repo',
	'repo.remove': 'Removed repo',
	'repo.fetch': 'Fetched',
	'repo.pull': 'Pulled',
	'repo.push': 'Pushed',
	'repo.switch': 'Switched',
	'repo.commit': 'Committed in',
	'repo.clone': 'Cloned',
	'repo.deploy': 'Deployed',
	'repo.deploy-edit': 'Changed the deploy script of',
	'github.connect': 'Started connecting GitHub',
	'github.disconnect': 'Disconnected GitHub',
	'github.key': 'Gave the server a key to',
	'github.merge': 'Merged',
	'github.close': 'Closed',
	'github.reopen': 'Reopened',
	'github.issue': 'Opened issue in',
	'github.comment': 'Commented on',
	'github.rerun': 'Reran',
	'github.cancel': 'Cancelled',
};
/** service.restart and container.stop read as "restart nginx.service". */
export function describeAudit(e: AuditEntry): string {
	const verb = verbs[e.action] ?? e.action.replace(/^(service|container)\./, '').replace(/^./, (c) => c.toUpperCase());
	return `${verb} ${e.detail}`.trim();
}

export function AuditPage() {
	const servers = useStore((s) => s.servers);
	const [server, setServer] = useState('');
	const [entries, setEntries] = useState<AuditEntry[] | null>(null);
	const [more, setMore] = useState(false);
	const load = async (before?: number) => {
		const page = await attempt(() => api.get<AuditEntry[]>(`/audit?server=${server}${before ? `&before=${before}` : ''}`));
		if (!page) return;
		setEntries((old) => (before && old ? [...old, ...page] : page));
		setMore(page.length === 100);
	};
	useEffect(() => {
		setEntries(null);
		void load();
		return onEvent((e) => e.type === 'audit' && (!server || e.entry.serverId === Number(server)) && setEntries((old) => old && [e.entry, ...old]));
	}, [server]);
	return (
		<div className="p-3">
			<div className="mb-3 flex items-center gap-3 px-1">
				<h1 className="text-base font-semibold">Audit log</h1>
				<select aria-label="Server" className="input ml-auto w-44" value={server} onChange={(e) => setServer(e.target.value)}>
					<option value="">All servers</option>
					{servers.map((s) => (
						<option key={s.id} value={s.id}>
							{s.name}
						</option>
					))}
				</select>
			</div>
			{!entries ? (
				<Spinner />
			) : (
				<div className="panel overflow-x-auto">
					<table className="grid-table">
						<thead>
							<tr>
								<th>Time</th>
								<th>Server</th>
								<th className="wide">Action</th>
								<th>From</th>
							</tr>
						</thead>
						<tbody>
							{entries.map((e) => (
								<tr key={e.id}>
									<td className="text-muted">{dateTime(e.ts)}</td>
									<td>{e.serverId && servers.some((s) => s.id === e.serverId) ? <Link href={`/servers/${e.serverId}`} className="hover:text-accent">{e.serverName}</Link> : e.serverName}</td>
									<td className="wide" title={e.detail}>
										{!e.ok && (
											<span className="mr-1.5 inline-flex items-center gap-1 align-middle text-crit">
												<CircleAlert size={12} /> Failed
											</span>
										)}
										{describeAudit(e)}
									</td>
									<td className="text-muted">{e.ip}</td>
								</tr>
							))}
						</tbody>
					</table>
					{!entries.length && <Empty>Nothing recorded yet</Empty>}
				</div>
			)}
			{more && entries && (
				<div className="mt-3 text-center">
					<button type="button" className="btn" onClick={() => load(entries.at(-1)!.id)}>
						Show older
					</button>
				</div>
			)}
		</div>
	);
}

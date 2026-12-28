import { CircleAlert } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import type { AuditEntry } from '../../shared/api.ts';
import { api, attempt } from '../lib/api.ts';
import { describeAudit } from '../lib/audit.ts';
import { dateTime } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { onEvent, useStore } from '../lib/store.ts';
import { Select } from '../ui/inputs.tsx';
import { Empty, Spinner } from '../ui/ui.tsx';

export function AuditPage() {
	const servers = useStore((s) => s.servers);
	const [server, setServer] = useState('');
	const [entries, setEntries] = useState<AuditEntry[] | null>(null);
	const [more, setMore] = useState(false);
	const filter = useRef(server);
	filter.current = server;
	const load = async (before?: number) => {
		const page = await attempt(() => api.get<AuditEntry[]>(`/audit?server=${server}${before ? `&before=${before}` : ''}`));
		if (!page || filter.current !== server) return;
		// a second click on "Show older" asks for the same page again, which is dropped here
		setEntries((old) => (before && old ? (old.at(-1)?.id === before ? [...old, ...page] : old) : page));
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
				<Select aria-label="Server" className="ml-auto w-44" value={server} onChange={setServer} options={[['', 'All servers'], ...servers.map((s) => [String(s.id), s.name] as const)]} />
			</div>
			{!entries ? (
				<Spinner />
			) : (
				<Entries entries={entries} known={servers.map((s) => s.id).join()} />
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

/** Apart, so that news about servers does not draw a long log again. `known` are the IDs that have a page. */
const Entries = memo(function Entries({ entries, known }: { entries: AuditEntry[]; known: string }) {
	const linked = new Set(known.split(',').map(Number));
	return (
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
							<td>{e.serverId && linked.has(e.serverId) ? <Link href={`/servers/${e.serverId}`} className="hover:text-accent">{e.serverName}</Link> : e.serverName}</td>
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
	);
});

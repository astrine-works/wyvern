import { Bell, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Alert } from '../../shared/api.ts';
import { api, attempt } from '../lib/api.ts';
import { duration } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { useStore } from '../lib/store.ts';
import { SeverityIcon, Swap } from './ui.tsx';

/** The page where the cause can be looked at or fixed. */
function whereTo(a: Alert): string {
	const server = `/servers/${a.serverId}`;
	if (a.kind === 'unit') return `${server}/services?unit=${encodeURIComponent(a.key.slice(`${a.serverId} unit `.length))}`;
	if (a.kind === 'cert') return `${server}/network`;
	return server;
}

export const dismissAlerts = (alerts: Alert[], dismissed: boolean) => attempt(() => api.post('/alerts/dismiss', { keys: alerts.map((a) => a.key), dismissed }));

/** The bell in the header, with every active alert under it. */
export function AlertsMenu() {
	const all = useStore((s) => s.alerts); // worst first
	const alerts = all.filter((a) => !a.dismissed);
	const menu = useRef<HTMLDivElement>(null);
	const [, opened] = useState(0); // renders again, so the ages are right when it opens
	if (!alerts.length) return null;
	const close = () => menu.current?.hidePopover();
	const noun = alerts.length === 1 ? 'alert' : 'alerts';
	return (
		<>
			<button type="button" className="btn btn-ghost" popoverTarget="alerts-menu">
				<Bell size={13} /> <Swap>{String(alerts.length)}</Swap> <span className="max-sm:sr-only">{noun}</span>
			</button>
			<div
				ref={menu}
				id="alerts-menu"
				popover="auto"
				role="dialog"
				aria-label="Active alerts"
				onBeforeToggle={() => opened((n) => n + 1)}
				className="fixed inset-auto top-12 right-4 m-0 w-95 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-surface text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_20px_60px_rgb(0_0_0/0.6)]"
			>
				<ul className="max-h-[min(60vh,440px)] overflow-auto p-1.5">
					{alerts.map((a) => (
						<li key={a.key} className="enter flex items-start rounded-md pr-1 hover:bg-raised">
							<Link href={whereTo(a)} onClick={close} className="flex min-w-0 flex-1 items-start gap-2 py-1.5 pl-2.5">
								<SeverityIcon severity={a.severity} />
								<span className="min-w-0 flex-1 break-words">
									<span className="font-medium">{a.serverName}</span> <span className="text-muted">{a.message}</span>
								</span>
								<span className="text-xs leading-5 text-muted">{duration(Date.now() - a.since)}</span>
							</Link>
							<button type="button" className="btn btn-ghost btn-icon ml-1 h-8" aria-label={`Dismiss ${a.serverName} ${a.message}`} title="Dismiss until it clears" onClick={() => dismissAlerts([a], true)}>
								<X size={13} />
							</button>
						</li>
					))}
				</ul>
				<div className="flex gap-1.5 border-t border-line p-1.5">
					<button type="button" className="btn btn-ghost flex-1" onClick={() => dismissAlerts(alerts, true)}>
						Dismiss all
					</button>
					<Link href="/alerts" onClick={close} className="btn btn-ghost flex-1">
						{all.length > alerts.length ? `${all.length - alerts.length} dismissed` : 'Alert rules'}
					</Link>
				</div>
			</div>
		</>
	);
}

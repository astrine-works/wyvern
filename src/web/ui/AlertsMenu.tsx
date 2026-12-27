import { Bell } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Alert } from '../../shared/api.ts';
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

/** The bell in the header, with every active alert under it. */
export function AlertsMenu() {
	const alerts = useStore((s) => s.alerts); // worst first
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
						<li key={a.key}>
							<Link href={whereTo(a)} onClick={close} className="flex items-start gap-2 rounded-md px-2.5 py-1.5 hover:bg-raised">
								<SeverityIcon severity={a.severity} />
								<span className="min-w-0 flex-1 break-words">
									<span className="font-medium">{a.serverName}</span> <span className="text-muted">{a.message}</span>
								</span>
								<span className="text-xs leading-5 text-muted">{duration(Date.now() - a.since)}</span>
							</Link>
						</li>
					))}
				</ul>
				<div className="border-t border-line p-1.5">
					<Link href="/alerts" onClick={close} className="btn btn-ghost w-full">
						Alert rules
					</Link>
				</div>
			</div>
		</>
	);
}

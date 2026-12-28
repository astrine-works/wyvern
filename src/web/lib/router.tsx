import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
addEventListener('popstate', notify);

export function navigate(to: string, opts: { replace?: boolean } = {}) {
	if (to === location.pathname + location.search) return;
	history[opts.replace ? 'replaceState' : 'pushState'](null, '', to);
	notify();
}
/**
 * Cookies ignore ports. A tunnel that is opened under the panel's own name would be sent the
 * session, and with it a server would control all others. So it gets another name of this machine.
 */
export const notOurs = (host: string) => (host !== location.hostname ? host : host === '127.0.0.1' ? 'localhost' : '127.0.0.1');

const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};
export function useLocation(): URL {
	return new URL(useSyncExternalStore(subscribe, () => location.href));
}

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
	return (
		<a
			{...rest}
			href={href}
			onClick={(e) => {
				onClick?.(e);
				if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
				e.preventDefault();
				navigate(href);
			}}
		/>
	);
}

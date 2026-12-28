import { type ComponentType, createElement, lazy, useState } from 'react';

/** A component whose code is fetched when first needed. Once it is there, it renders without a fallback. */
export function later<P extends object>(load: () => Promise<ComponentType<P>>) {
	let ready: ComponentType<P> | undefined;
	const preload = () => load().then((c) => (ready = c));
	const Lazy: ComponentType<P> = lazy<ComponentType<P>>(() => preload().then((c) => ({ default: c })));
	const Later = (props: P) => {
		// chosen once, as switching between the two would mount the page again
		const [Page] = useState(() => ready ?? Lazy);
		return createElement(Page, props);
	};
	return Object.assign(Later, { preload });
}

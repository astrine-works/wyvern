import { useSyncExternalStore } from 'react';
import { onEvent } from './store.ts';

/** Open terminals live outside React, so moving between pages does not end them. */
export interface Pane {
	id: number;
	el: HTMLDivElement;
	open: boolean;
	start(): void;
	focus(): void;
	find(text: string, back?: boolean): void;
	dispose(): void;
}
export interface TermTab {
	id: number;
	title: string;
	direction: 'row' | 'column';
	panes: Pane[];
}
interface Group {
	tabs: TermTab[];
	active: number;
}

const groups = new Map<number, Group>();
const none: Group = { tabs: [], active: 0 };
const listeners = new Set<() => void>();

export const getGroup = (server: number) => groups.get(server) ?? none;
export function setGroup(server: number, change: (g: Group) => Group) {
	const next = change(getGroup(server));
	if (next.tabs.length) groups.set(server, next);
	else groups.delete(server);
	refresh();
}
/** Panes are mutable, so a change inside one needs a new snapshot. */
export function refresh() {
	for (const [k, g] of groups) groups.set(k, { ...g });
	listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};
export const useGroup = (server: number) => useSyncExternalStore(subscribe, () => getGroup(server));
// a removed server has no page left, so nothing could close its terminals and free their scrollback
onEvent((e) => {
	if (e.type !== 'server-removed') return;
	getGroup(e.id).tabs.forEach((t) => t.panes.forEach((p) => p.dispose()));
	setGroup(e.id, () => none);
});
export const liveSessions = () => [...groups.values()].flatMap((g) => g.tabs.flatMap((t) => t.panes)).filter((p) => p.open).length;

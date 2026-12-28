import { useSyncExternalStore } from 'react';
import type { Alert, AuditEntry, AuthStatus, PanelEvent, ServerView, Tunnel } from '../../shared/api.ts';

export interface State {
	auth: AuthStatus | null; // null until the first answer
	live: boolean;
	version: string;
	servers: ServerView[];
	alerts: Alert[];
	tunnels: Tunnel[];
	activity: AuditEntry[];
}

let state: State = { auth: null, live: false, version: '', servers: [], alerts: [], tunnels: [], activity: [] };
const listeners = new Set<() => void>();
let due: number | undefined;
const tell = () => {
	clearTimeout(due);
	due = undefined;
	listeners.forEach((l) => l());
};
const set = (next: Partial<State>) => {
	state = { ...state, ...next };
	tell();
};
/** For news about servers already on screen: with many of them it never stops, so it is drawn in batches. */
const setSoon = (servers: ServerView[]) => {
	state = { ...state, servers };
	due ??= window.setTimeout(tell, 100);
};

export const getState = () => state;
/** Kept outside of the hook, or React would subscribe again on every render. */
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};
export function useStore<T>(select: (s: State) => T): T {
	return useSyncExternalStore(subscribe, () => select(state));
}
export const useServer = (id: number) => useStore((s) => s.servers.find((x) => x.id === id));

/** For `memo`: nothing but the live readings differs, which most views do not show. */
export function sameButReadings(a: ServerView, b: ServerView): boolean {
	const keys = Object.keys(a) as (keyof ServerView)[];
	return keys.length === Object.keys(b).length && keys.every((k) => k === 'sample' || k === 'spark' || a[k] === b[k]);
}

const names = new Intl.Collator(undefined, { numeric: true });
const byName = (a: ServerView, b: ServerView) => names.compare(a.name, b.name);
/** Every word of the query has to appear somewhere in what is known about the server. */
export function matchesServer(s: ServerView, query: string): boolean {
	const text = `${s.name} ${s.user}@${s.host}:${s.port} ${s.tags.join(' ')} ${s.caps?.distro ?? ''} ${s.state}`.toLowerCase();
	return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}
const eventListeners = new Set<(e: PanelEvent) => void>();
/** Run output and other events that are too specific for the shared state. */
export function onEvent(fn: (e: PanelEvent) => void): () => void {
	eventListeners.add(fn);
	return () => eventListeners.delete(fn);
}

function apply(e: PanelEvent) {
	switch (e.type) {
		case 'hello':
			set({ live: true, version: e.version, servers: e.servers.sort(byName), alerts: e.alerts, tunnels: e.tunnels });
			break;
		case 'server':
			if (state.servers.some((s) => s.id === e.server.id && s.name === e.server.name)) setSoon(state.servers.map((s) => (s.id === e.server.id ? e.server : s)));
			else set({ servers: [...state.servers.filter((s) => s.id !== e.server.id), e.server].sort(byName) });
			break;
		case 'server-removed':
			set({ servers: state.servers.filter((s) => s.id !== e.id) });
			break;
		case 'sample':
			setSoon(state.servers.map((s) => (s.id === e.id ? { ...s, sample: e.sample } : s)));
			break;
		case 'alerts':
			set({ alerts: e.alerts });
			break;
		case 'tunnels':
			set({ tunnels: e.tunnels });
			break;
		case 'audit':
			set({ activity: [e.entry, ...state.activity].slice(0, 20) });
			break;
	}
	eventListeners.forEach((l) => l(e));
}

let socket: WebSocket | null = null;
let retry = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let viewed: number[] = [];

const sendView = () => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'view', ids: document.hidden ? [] : viewed }));
/** Tells the panel which servers are on screen, so only those are sampled often. */
export function setViewed(ids: number[]) {
	viewed = ids;
	sendView();
}
document.addEventListener('visibilitychange', sendView);

export const wsUrl = (path: string) => `${location.origin.replace(/^http/, 'ws')}${path}`;

function connect() {
	clearTimeout(timer);
	const ws = new WebSocket(wsUrl('/ws/events'));
	socket = ws;
	ws.onopen = () => {
		retry = 0;
		sendView();
	};
	ws.onmessage = (m) => apply(JSON.parse(m.data as string) as PanelEvent);
	ws.onclose = () => {
		if (socket !== ws) return;
		socket = null;
		set({ live: false });
		timer = setTimeout(() => void refreshAuth(), Math.min(1000 * 2 ** retry++, 15_000) * (0.5 + Math.random() / 2));
	};
}

/** Asks who we are and opens the event socket when logged in. */
export async function refreshAuth() {
	clearTimeout(timer);
	try {
		const auth = (await (await fetch('/api/status')).json()) as AuthStatus;
		set({ auth });
		if (auth.status === 'ok') {
			if (!socket) connect();
		} else signedOut(auth);
	} catch {
		timer = setTimeout(() => void refreshAuth(), Math.min(1000 * 2 ** retry++, 15_000));
	}
}
export function signedOut(auth: AuthStatus = { status: 'login', skipCode: state.auth?.skipCode ?? false }) {
	const ws = socket;
	socket = null;
	ws?.close();
	set({ auth, live: false, servers: [], alerts: [], tunnels: [], activity: [] });
}
export const setActivity = (activity: AuditEntry[]) => set({ activity });

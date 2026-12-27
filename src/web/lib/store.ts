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
const set = (next: Partial<State>) => {
	state = { ...state, ...next };
	listeners.forEach((l) => l());
};

export const getState = () => state;
export function useStore<T>(select: (s: State) => T): T {
	return useSyncExternalStore(
		(l) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		() => select(state),
	);
}
export const useServer = (id: number) => useStore((s) => s.servers.find((x) => x.id === id));

const byName = (a: ServerView, b: ServerView) => a.name.localeCompare(b.name, undefined, { numeric: true });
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
			set({ servers: [...state.servers.filter((s) => s.id !== e.server.id), e.server].sort(byName) });
			break;
		case 'server-removed':
			set({ servers: state.servers.filter((s) => s.id !== e.id) });
			break;
		case 'sample':
			set({ servers: state.servers.map((s) => (s.id === e.id ? { ...s, sample: e.sample } : s)) });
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

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiErrorBody, ErrorCode } from '../../shared/api.ts';
import { askReauth, askSudo, toast } from '../ui/dialogs.tsx';
import { signedOut } from './store.ts';

export class Failure extends Error {
	readonly code: ErrorCode | 'offline' | 'cancelled';
	constructor(code: Failure['code'], message: string) {
		super(message);
		this.code = code;
	}
}

export async function failureOf(res: Response): Promise<Failure> {
	const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
	return new Failure(body?.error ?? 'internal', body?.message ?? `The panel answered with an error (${res.status}).`);
}

async function send<T>(method: string, path: string, body: unknown, ask: boolean): Promise<T> {
	for (;;) {
		let res: Response;
		try {
			res = await fetch(`/api${path}`, {
				method,
				...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
			});
		} catch {
			throw new Failure('offline', 'The panel is not reachable.');
		}
		if (res.ok) return (await res.json()) as T;
		const failure = await failureOf(res);
		if (!(await recover(failure, path, ask))) throw failure;
	}
}

/** Asks for the password an action needs. True means: try again. */
export async function recover(f: Failure, path: string, ask: boolean): Promise<boolean> {
	if (f.code === 'unauthenticated') {
		signedOut();
		return false;
	}
	if (!ask) return false;
	const server = /^\/servers\/(\d+)/.exec(path)?.[1];
	const done = f.code === 'reauth-required' ? await askReauth() : f.code === 'sudo-required' && server ? await askSudo(Number(server)) : null;
	if (done === false) throw new Failure('cancelled', 'Cancelled');
	return done === true;
}

export const api = {
	/** Reads never open a password prompt by themselves; see `Problem` for how they ask. */
	get: <T>(path: string, ask = false) => send<T>('GET', path, undefined, ask),
	post: <T = object>(path: string, body: unknown = {}) => send<T>('POST', path, body, true),
	put: <T = object>(path: string, body: unknown = {}) => send<T>('PUT', path, body, true),
	delete: <T = object>(path: string) => send<T>('DELETE', path, undefined, true),
};

/** Runs an action, reports the outcome and returns undefined when it failed. */
export async function attempt<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
	try {
		const result = await fn();
		if (done) toast(done);
		return result;
	} catch (e) {
		if (!(e instanceof Failure && (e.code === 'cancelled' || e.code === 'unauthenticated'))) toast((e as Error).message, 'error');
		return undefined;
	}
}

export interface Loaded<T> {
	data: T | undefined;
	error: Failure | null;
	reload: () => Promise<void>;
}
/** Loads `path`, again every `every` ms while the page is visible. A null path waits. */
export function useLoad<T>(path: string | null, every = 0): Loaded<T> {
	const [state, setState] = useState<{ path: string | null; data: T | undefined; error: Failure | null }>({ path: null, data: undefined, error: null });
	const current = useRef(path);
	current.current = path;
	// a poll and a reload after an action overlap, and the older answer may come last
	const asked = useRef(0);
	const answered = useRef(0);
	const reload = useCallback(async () => {
		if (!path) return;
		const mine = ++asked.current;
		const late = () => current.current !== path || mine < answered.current;
		try {
			const data = await api.get<T>(path);
			if (late()) return;
			answered.current = mine;
			setState({ path, data, error: null });
		} catch (e) {
			if (late()) return;
			answered.current = mine;
			setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: e as Failure }));
		}
	}, [path]);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>;
		let stopped = false;
		let first = true;
		const tick = async () => {
			// the first load happens in a background tab too, or it would never happen without `every`
			if (first || !document.hidden) await reload();
			first = false;
			if (every && !stopped) timer = setTimeout(tick, every);
		};
		void tick();
		return () => {
			stopped = true;
			clearTimeout(timer);
		};
	}, [reload, every]);
	const fresh = state.path === path;
	return { data: fresh ? state.data : undefined, error: fresh ? state.error : null, reload };
}

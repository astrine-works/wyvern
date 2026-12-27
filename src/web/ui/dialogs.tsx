import { cloneElement, type FormEvent, type ReactElement, type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { Refusal, ServerView } from '../../shared/api.ts';
import { api } from '../lib/api.ts';
import { getState } from '../lib/store.ts';
import { PasswordInput } from './inputs.tsx';

// ---- toasts ----

interface Toast {
	id: number;
	text: string;
	kind: 'info' | 'error';
	leaving?: boolean;
}
let toasts: Toast[] = [];
let nextId = 1;

// ---- dialogs ----

interface Open {
	id: number;
	render: (close: (value: unknown) => void) => ReactNode;
	resolve: (value: unknown) => void;
	leaving?: boolean;
}
let open: Open[] = [];

/** How long closed dialogs and toasts stay to fade out, in ms. The transitions in index.css take as long. */
const LEAVE = 140;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};

export function toast(text: string, kind: Toast['kind'] = 'info') {
	const t = { id: nextId++, text, kind };
	toasts = [...toasts.slice(-3), t];
	notify();
	setTimeout(() => dismiss(t.id), kind === 'error' ? 9_000 : 3_500);
}
function dismiss(id: number) {
	toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
	notify();
	setTimeout(() => {
		toasts = toasts.filter((t) => t.id !== id);
		notify();
	}, LEAVE);
}

/** Shows a dialog and resolves with the value it closes with, undefined when dismissed. */
export function showDialog<T>(render: (close: (value?: T) => void) => ReactNode): Promise<T | undefined> {
	return new Promise((resolve) => {
		open = [...open, { id: nextId++, render: render as Open['render'], resolve: resolve as Open['resolve'] }];
		notify();
	});
}

/** Replaces the browser's own bubble. A <Field> shows the message itself, other inputs get a toast. */
function refused(e: Event) {
	e.preventDefault();
	const el = e.target;
	if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.form?.querySelector('input:invalid, textarea:invalid') !== el) return;
	el.focus();
	if (!el.closest('.field')) toast(`${el.ariaLabel ?? 'Form'}: ${el.validationMessage}`, 'error');
}

export function Overlays() {
	const dialogs = useSyncExternalStore(subscribe, () => open);
	const messages = useSyncExternalStore(subscribe, () => toasts);
	useEffect(() => {
		document.addEventListener('invalid', refused, true);
		return () => document.removeEventListener('invalid', refused, true);
	}, []);
	return (
		<>
			{dialogs.map((d) => (
				<Modal
					key={d.id}
					leaving={d.leaving}
					onClose={(value) => {
						open = open.map((o) => (o.id === d.id ? { ...o, leaving: true } : o));
						notify();
						d.resolve(value);
						setTimeout(() => {
							open = open.filter((o) => o.id !== d.id);
							notify();
						}, LEAVE);
					}}
					render={d.render}
				/>
			))}
			<div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-90 max-w-[calc(100vw-2rem)] flex-col gap-2">
				{messages.map((t) => (
					<div key={t.id} role={t.kind === 'error' ? 'alert' : 'status'} className={`${t.leaving ? 'leave' : 'lift'} pointer-events-auto flex gap-3 rounded-lg border border-line bg-raised px-3 py-2 shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_6px_20px_rgb(0_0_0/0.45)]`}>
						<span className="min-w-0 flex-1 break-words whitespace-pre-line">
							{t.kind === 'error' && <span className="font-medium text-crit">Failed: </span>}
							{t.text}
						</span>
						<button type="button" className="self-start text-muted hover:text-fg" onClick={() => dismiss(t.id)} aria-label="Dismiss">
							×
						</button>
					</div>
				))}
			</div>
		</>
	);
}

function Modal({ render, leaving, onClose }: { render: Open['render']; leaving?: boolean; onClose: (value: unknown) => void }) {
	const ref = useRef<HTMLDialogElement>(null);
	useEffect(() => void ref.current?.showModal(), []);
	const close = (value: unknown) => {
		ref.current?.close(); // first, so that whoever waits for the answer can move the focus
		onClose(value);
	};
	return (
		<dialog
			ref={ref}
			inert={leaving}
			className="lift fixed inset-0 z-50 m-auto max-h-[85vh] w-110 max-w-[calc(100vw-2rem)] overflow-auto rounded-xl border border-line bg-surface p-5 text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_20px_60px_rgb(0_0_0/0.6)]"
			onCancel={(e) => {
				e.preventDefault();
				close(undefined);
			}}
		>
			{render(close)}
		</dialog>
	);
}

export function DialogForm({
	title,
	children,
	submit,
	danger,
	disabled,
	onSubmit,
	onCancel,
}: {
	title: string;
	children?: ReactNode;
	submit: string;
	danger?: boolean;
	disabled?: boolean;
	onSubmit: (data: FormData) => Promise<unknown> | unknown;
	onCancel: () => void;
}) {
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const handle = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const data = new FormData(e.currentTarget);
		setBusy(true);
		setError('');
		try {
			await onSubmit(data);
		} catch (err) {
			setError((err as Error).message);
			setBusy(false);
		}
	};
	return (
		<form onSubmit={handle} className="flex flex-col gap-3">
			<h2 className="text-base font-semibold">{title}</h2>
			{children}
			{error && (
				<p role="alert" className="text-crit">
					{error}
				</p>
			)}
			<div className="mt-1 flex justify-end gap-2">
				<button type="button" className="btn" onClick={onCancel}>
					Cancel
				</button>
				<button type="submit" disabled={busy || disabled} className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}>
					{submit}
				</button>
			</div>
		</form>
	);
}

/** The hint describes the control instead of becoming part of its name. So does what is wrong with its value. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactElement<{ id?: string; 'aria-describedby'?: string }> }) {
	const id = useId();
	const [error, setError] = useState('');
	return (
		<div
			className="field flex flex-col gap-1"
			onInvalidCapture={(e) => (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) && setError(e.target.validationMessage)}
			onInput={() => setError('')}
		>
			<label htmlFor={id} className="field-label self-start">
				{label}
			</label>
			{cloneElement(children, { id, 'aria-describedby': error ? `${id}-error` : hint ? `${id}-hint` : undefined })}
			{error && (
				<span id={`${id}-error`} role="alert" className="enter text-xs text-crit">
					{error}
				</span>
			)}
			{hint && (
				<span id={`${id}-hint`} className="text-xs text-muted">
					{hint}
				</span>
			)}
		</div>
	);
}

/** Yes or no. With `type`, the user must type that text first. */
export async function confirm(opts: { title: string; body?: ReactNode; action: string; danger?: boolean; type?: string }): Promise<boolean> {
	const answer = await showDialog<boolean>((close) => (
		<DialogForm
			title={opts.title}
			submit={opts.action}
			danger={opts.danger}
			onCancel={() => close(false)}
			onSubmit={(d) => {
				if (opts.type && d.get('confirm') !== opts.type) throw new Error(`Type ${opts.type} to confirm.`);
				close(true);
			}}
		>
			{opts.body && <div className="text-muted">{opts.body}</div>}
			{opts.type && (
				<Field label={`Type ${opts.type} to confirm`}>
					<input name="confirm" className="input" autoComplete="off" autoFocus />
				</Field>
			)}
		</DialogForm>
	));
	return answer === true;
}

export async function prompt(opts: { title: string; label: string; value?: string; action: string; hint?: string }): Promise<string | undefined> {
	return showDialog<string>((close) => (
		<DialogForm title={opts.title} submit={opts.action} onCancel={() => close()} onSubmit={(d) => close(String(d.get('value')))}>
			<Field label={opts.label} hint={opts.hint}>
				<input name="value" className="input" defaultValue={opts.value} autoComplete="off" required autoFocus onFocus={(e) => e.target.select()} />
			</Field>
		</DialogForm>
	));
}

const once = <A extends unknown[]>(fn: (...a: A) => Promise<boolean>) => {
	let running: Promise<boolean> | null = null; // several requests can fail for the same reason at once
	return (...a: A) => (running ??= fn(...a).finally(() => (running = null)));
};

export const askReauth = once(async () => {
	const ok = await showDialog<boolean>((close) => (
		<DialogForm
			title="Confirm it is you"
			submit="Continue"
			onCancel={() => close(false)}
			onSubmit={async (d) => {
				await api.post('/reauth', { password: d.get('password') });
				close(true);
			}}
		>
			<Field label="Wyvern password">
				<PasswordInput name="password" autoComplete="current-password" required autoFocus />
			</Field>
		</DialogForm>
	));
	return ok === true;
});

/**
 * Asks for the sudo password of every given server that needs one, all at once. Resolves with the
 * servers that are ready, or undefined when the user cancels.
 */
export async function askSudoFor(ids: number[]): Promise<number[] | undefined> {
	const locked = getState().servers.filter((s) => ids.includes(s.id) && s.caps?.sudo === 'password' && (s.sudoUntil ?? 0) < Date.now() + 30_000);
	if (!locked.length) return ids;
	const skipped = await showDialog<number[]>((close) => <SudoForMany servers={locked} close={close} />);
	return skipped && ids.filter((id) => !skipped.includes(id));
}
function SudoForMany({ servers, close }: { servers: ServerView[]; close: (skipped?: number[]) => void }) {
	const [left, setLeft] = useState(servers.map(({ id, name }) => ({ id, name })));
	const [tried, setTried] = useState(false);
	return (
		<DialogForm
			title="This needs root"
			submit="Continue"
			onCancel={() => close()}
			onSubmit={async (d) => {
				const refused = await api.post<(Refusal & { id: number })[]>('/fleet/sudo', { serverIds: left.map((s) => s.id), password: d.get('password') });
				if (!refused.length) return close([]);
				setLeft(refused);
				setTried(true);
				throw new Error(refused.length === 1 ? `${refused[0]!.name}: ${refused[0]!.message}` : `${refused.length} servers did not accept it.`);
			}}
		>
			<p className="max-h-32 overflow-auto break-words text-muted">{left.map((s) => s.name).join(', ')}</p>
			<Field label={left.length === 1 ? 'Sudo password' : `Sudo password for these ${left.length} servers`} hint="Kept in the panel's memory for 5 minutes, or until the last server had its turn. Never stored.">
				<PasswordInput name="password" autoComplete="off" required autoFocus />
			</Field>
			{tried && (
				<button type="button" className="btn btn-ghost self-start" onClick={() => close(left.map((s) => s.id))}>
					Continue without {left.length === 1 ? 'it' : `these ${left.length}`}
				</button>
			)}
		</DialogForm>
	);
}

export const askSudo = once(async (id: number) => {
	const server = getState().servers.find((s) => s.id === id);
	const ok = await showDialog<boolean>((close) => (
		<DialogForm
			title="This needs root"
			submit="Continue"
			onCancel={() => close(false)}
			onSubmit={async (d) => {
				await api.post(`/servers/${id}/sudo`, { password: d.get('password') });
				close(true);
			}}
		>
			<Field label={`Sudo password for ${server?.user}@${server?.name}`} hint="Kept in the panel's memory for 5 minutes, never stored.">
				<PasswordInput name="password" autoComplete="off" required autoFocus />
			</Field>
		</DialogForm>
	));
	return ok === true;
});

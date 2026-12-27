import { cloneElement, type FormEvent, type ReactElement, type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../lib/api.ts';
import { getState } from '../lib/store.ts';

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

export function Overlays() {
	const dialogs = useSyncExternalStore(subscribe, () => open);
	const messages = useSyncExternalStore(subscribe, () => toasts);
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
						<span className="min-w-0 flex-1 break-words">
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

/** The hint describes the control instead of becoming part of its name. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactElement<{ 'aria-describedby'?: string }> }) {
	const id = useId();
	return (
		<div className="flex flex-col gap-1">
			<label className="flex flex-col gap-1">
				<span className="field-label">{label}</span>
				{hint ? cloneElement(children, { 'aria-describedby': id }) : children}
			</label>
			{hint && (
				<span id={id} className="text-xs text-muted">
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
				<input name="password" type="password" className="input" autoComplete="current-password" required autoFocus />
			</Field>
		</DialogForm>
	));
	return ok === true;
});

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
				<input name="password" type="password" className="input" autoComplete="off" required autoFocus />
			</Field>
		</DialogForm>
	));
	return ok === true;
});

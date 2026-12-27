import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { renderSVG } from 'uqr';
import { api } from '../lib/api.ts';
import { navigate, useLocation } from '../lib/router.tsx';
import { refreshAuth, useStore } from '../lib/store.ts';
import { Field } from '../ui/dialogs.tsx';

function Card({ title, children }: { title: string; children: ReactNode }) {
	return (
		<main className="flex min-h-full items-center justify-center p-4">
			<div className="w-90">
				<div className="mb-5 flex items-center gap-2 text-lg font-semibold">
					<img src="/icon.svg" alt="" width={26} height={26} /> {title}
				</div>
				{children}
			</div>
		</main>
	);
}

function useSubmit(send: (data: Record<string, string>) => Promise<unknown>) {
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
		setBusy(true);
		setError('');
		try {
			await send(data);
			navigate('/', { replace: true });
			await refreshAuth();
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setBusy(false);
		}
	};
	const message = error && (
		<p role="alert" className="text-crit">
			{error}
		</p>
	);
	return { onSubmit, busy, message };
}

function Code() {
	const skipCode = useStore((s) => s.auth?.skipCode);
	if (skipCode) return <p className="text-warn">Testing mode: no authenticator code needed.</p>;
	return (
		<Field label="6-digit code">
			<input name="code" className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required />
		</Field>
	);
}

export function Login() {
	const { onSubmit, busy, message } = useSubmit((d) => api.post('/login', d));
	return (
		<Card title="Log in to Wyvern">
			<form onSubmit={onSubmit} className="flex flex-col gap-3">
				<Field label="Name">
					<input name="name" className="input" autoComplete="username" required autoFocus />
				</Field>
				<Field label="Password">
					<input name="password" type="password" className="input" autoComplete="current-password" required />
				</Field>
				<Code />
				{message}
				<button type="submit" className="btn btn-primary mt-1" disabled={busy}>
					Log in
				</button>
				<p className="text-xs text-muted">
					Locked out? Run <code className="font-mono">wyvern reset-password</code> on the machine that hosts the panel.
				</p>
			</form>
		</Card>
	);
}

export function Setup() {
	const token = useLocation().hash.slice(1);
	const skipCode = useStore((s) => s.auth?.skipCode);
	const [secret, setSecret] = useState('');
	const [problem, setProblem] = useState('');
	useEffect(() => {
		if (token) api.post<{ secret: string }>('/setup/begin', { token }).then((r) => setSecret(r.secret), (e: Error) => setProblem(e.message));
	}, [token]);
	const { onSubmit, busy, message } = useSubmit((d) => {
		if (d.password !== d.repeat) throw new Error('The two passwords differ.');
		return api.post('/setup/finish', { token, name: d.name, password: d.password, code: d.code });
	});
	if (!token || problem) {
		return (
			<Card title="Set up Wyvern">
				<p role={problem ? 'alert' : undefined}>{problem || 'Open the setup link that Wyvern printed in its console. It works once.'}</p>
			</Card>
		);
	}
	if (!secret) return null;
	const uri = `otpauth://totp/Wyvern:${location.hostname}?secret=${secret}&issuer=Wyvern`;
	return (
		<Card title="Set up Wyvern">
			<form onSubmit={onSubmit} className="flex flex-col gap-3">
				<Field label="Name">
					<input name="name" className="input" autoComplete="username" maxLength={64} required autoFocus />
				</Field>
				<Field label="Password" hint="At least 12 characters. It protects root on every server you add.">
					<input name="password" type="password" className="input" autoComplete="new-password" minLength={12} required />
				</Field>
				<Field label="Repeat the password">
					<input name="repeat" type="password" className="input" autoComplete="new-password" required />
				</Field>
				{!skipCode && (
					<div className="mt-1 flex gap-3">
						<img src={`data:image/svg+xml,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`} alt="QR code for an authenticator app" width={132} height={132} className="rounded-lg" />
						<div className="min-w-0 text-muted">
							Scan this with an authenticator app, or type in the key:
							<code data-testid="secret" className="mt-1 block font-mono text-xs break-all text-fg">
								{secret}
							</code>
						</div>
					</div>
				)}
				<Code />
				{message}
				<button type="submit" className="btn btn-primary mt-1" disabled={busy}>
					Finish setup
				</button>
			</form>
		</Card>
	);
}

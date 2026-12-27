import { ShieldAlert } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import type { HostKey, ScannedKey, ServerView } from '../../shared/api.ts';
import { installCommand } from '../../shared/install.ts';
import { api, attempt, type Failure } from '../lib/api.ts';
import { Field } from '../ui/dialogs.tsx';
import { PasswordInput } from '../ui/inputs.tsx';
import { CopyBox, Section, Spinner, Tabs } from '../ui/ui.tsx';

/** Everything that stands between a server and its first (or next) connection. */
export function Connect({ server: s }: { server: ServerView }) {
	const refused = s.state === 'auth-failed';
	const [how, setHow] = useState<'command' | 'password' | 'done'>(s.auth === 'imported' && !refused ? 'done' : 'command');
	if (s.state === 'hostkey-changed') return <Changed server={s} />;
	return (
		<div className="flex w-full max-w-190 flex-col gap-3 p-4">
			{refused && (
				<p role="alert" className="px-1">
					{s.detail}. Wyvern does not retry on its own, because repeated failures can get this machine banned.
				</p>
			)}
			<Section
				title={refused ? 'Install the key' : '1. Let Wyvern in'}
				actions={
					<Tabs
						label="How to install the key"
						value={how}
						onChange={setHow}
						options={[['command', 'Run a command'], ['password', 'Use a password once'], ...(s.auth === 'imported' ? ([['done', 'Already installed']] as const) : [])]}
					/>
				}
			>
				<div className="p-3">
					{how === 'command' && (
						<>
							<p className="mb-2 text-muted">
								Run this on the server as <span className="text-fg">{s.user}</span>. It adds a public key and prints the server's fingerprints.
							</p>
							<CopyBox text={installCommand(s.publicKey)} label="Copy the command" />
						</>
					)}
					{how === 'password' && <p className="text-muted">Wyvern logs in once with the password of {s.user} to install its key. The password is not stored.</p>}
					{how === 'done' && <p className="text-muted">The public half of your key is already in authorized_keys.</p>}
				</div>
			</Section>
			{refused ? <Again server={s} password={how === 'password'} /> : <Verify server={s} password={how === 'password'} />}
		</div>
	);
}

const PasswordField = ({ user }: { user: string }) => (
	<Field label={`Password of ${user}`}>
		<PasswordInput name="password" className="max-w-70" autoComplete="off" required />
	</Field>
);

function Again({ server: s, password }: { server: ServerView; password: boolean }) {
	const [busy, setBusy] = useState(false);
	const submit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const pw = new FormData(e.currentTarget).get('password');
		setBusy(true);
		await attempt(() => (password ? api.post(`/servers/${s.id}/install-key`, { password: pw }) : api.post(`/servers/${s.id}/connect`)));
		setBusy(false);
	};
	return (
		<form onSubmit={submit} className="flex flex-col items-start gap-3 px-1">
			{password && <PasswordField user={s.user} />}
			<button type="submit" className="btn btn-primary" disabled={busy}>
				{password ? 'Install the key and connect' : 'Try again'}
			</button>
		</form>
	);
}

function useScan(s: ServerView) {
	const [found, setFound] = useState<ScannedKey | null>(null);
	const [error, setError] = useState('');
	const scan = async () => {
		setFound(null);
		setError('');
		try {
			setFound(await api.post<ScannedKey>(`/servers/${s.id}/scan`));
		} catch (e) {
			setError((e as Failure).message);
		}
	};
	useEffect(() => void scan(), [s.id, s.host, s.port, s.jumpId]);
	return { found, error, scan };
}

const Print = ({ k }: { k: HostKey }) => (
	<div className="rounded-lg border border-line bg-bg px-3 py-2">
		<div className="text-xs text-muted">{k.type}</div>
		<code className="font-mono break-all">{k.fingerprint}</code>
	</div>
);

function Verify({ server: s, password }: { server: ServerView; password: boolean }) {
	const { found, error, scan } = useScan(s);
	const [busy, setBusy] = useState(false);
	const submit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const pw = new FormData(e.currentTarget).get('password');
		setBusy(true);
		await attempt(async () => {
			await api.post(`/servers/${s.id}/host-key`, { ...found, wait: password });
			if (password) await api.post(`/servers/${s.id}/install-key`, { password: pw });
		});
		setBusy(false);
	};
	return (
		<Section title="2. Check that it is your server">
			<form onSubmit={submit} className="flex flex-col items-start gap-3 p-3">
				{error ? (
					<>
						<p role="alert">{error}</p>
						<button type="button" className="btn" onClick={scan}>
							Try again
						</button>
					</>
				) : !found ? (
					<Spinner />
				) : (
					<>
						<p className="text-muted">
							{s.host} presents this fingerprint. Compare it with the {found.type.replace('ssh-', '').toUpperCase()} line the command printed, or with the one your provider shows.
						</p>
						<Print k={found} />
						{found.known && <p className="text-muted">You have confirmed this key before: it is in ~/.ssh/known_hosts on the machine that runs Wyvern.</p>}
						{password && <PasswordField user={s.user} />}
						<button type="submit" className="btn btn-primary" disabled={busy}>
							It matches, connect
						</button>
					</>
				)}
			</form>
		</Section>
	);
}

function Changed({ server: s }: { server: ServerView }) {
	const { found, error, scan } = useScan(s);
	return (
		<div className="w-full max-w-190 p-4">
			<Section
				title={
					<span className="flex items-center gap-2 text-crit">
						<ShieldAlert size={15} /> The host key of {s.name} has changed
					</span>
				}
			>
				<div className="flex flex-col gap-3 p-3">
					<p>
						Something else is answering at {s.host}, or the server was reinstalled. Wyvern has stopped connecting. If you did not reinstall it or change its keys, treat this as an attack: do not continue, and check from another
						network.
					</p>
					{s.hostKey && (
						<div>
							<h3 className="mb-1 font-medium">You confirmed</h3>
							<Print k={s.hostKey} />
						</div>
					)}
					<div>
						<h3 className="mb-1 font-medium">It now presents</h3>
						{error ? <p role="alert">{error}</p> : found ? <Print k={found} /> : <Spinner />}
					</div>
					<div className="flex gap-2">
						<button type="button" className="btn" onClick={scan}>
							Read it again
						</button>
						<button type="button" className="btn btn-danger" disabled={!found} onClick={() => attempt(() => api.post(`/servers/${s.id}/host-key`, found))}>
							I checked it, trust the new key
						</button>
					</div>
				</div>
			</Section>
		</div>
	);
}

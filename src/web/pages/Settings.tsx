import type { SessionInfo } from '../../shared/api.ts';
import { api, attempt, useLoad } from '../lib/api.ts';
import { ago } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { DialogForm, Field, showDialog, toast } from '../ui/dialogs.tsx';
import { PasswordInput } from '../ui/inputs.tsx';
import { Loader, Section } from '../ui/ui.tsx';

const browser = (agent: string) => {
	const name = /(Firefox|Edg|OPR|Chrome|Safari)\//.exec(agent)?.[1];
	const system = /(Windows|Mac OS X|Android|iPhone|iPad|Linux)/.exec(agent)?.[1];
	return [{ Edg: 'Edge', OPR: 'Opera' }[name ?? ''] ?? name ?? 'Unknown browser', system?.replace('Mac OS X', 'macOS')].filter(Boolean).join(' on ');
};

export function SettingsPage() {
	const sessions = useLoad<SessionInfo[]>('/sessions');
	const version = useStore((s) => s.version);
	const changePassword = () =>
		showDialog((close) => (
			<DialogForm
				title="Change password"
				submit="Change"
				onCancel={() => close()}
				onSubmit={async (d) => {
					if (d.get('password') !== d.get('repeat')) throw new Error('The two passwords differ.');
					await api.post('/password', { password: d.get('password') });
					toast('Password changed. Other browsers are logged out.');
					close();
					void sessions.reload();
				}}
			>
				<p className="text-muted">Logs out all other browsers and closes your open terminals.</p>
				<Field label="New password" hint="At least 12 characters.">
					<PasswordInput name="password" autoComplete="new-password" minLength={12} required autoFocus />
				</Field>
				<Field label="Repeat it">
					<PasswordInput name="repeat" autoComplete="new-password" required />
				</Field>
			</DialogForm>
		));
	return (
		<div className="mx-auto flex max-w-190 flex-col gap-3 p-3">
			<Section title="Password and authenticator">
				<div className="flex items-center gap-4 p-3">
					<p className="text-muted">
						To replace the authenticator, run <code className="font-mono text-xs">wyvern reset-password</code> on the machine that hosts the panel.
					</p>
					<button type="button" className="btn ml-auto" onClick={changePassword}>
						Change password
					</button>
				</div>
			</Section>
			<Section title="Sessions">
				<Loader load={sessions}>
					{(list) => (
						<ul className="py-1">
							{list.map((x) => (
								<li key={x.id} className="flex items-center gap-3 px-3 py-1.5">
									<span>{browser(x.agent)}</span>
									<span className="text-muted">
										{x.ip}, {x.current ? 'this browser' : `active ${ago(x.lastSeen)}`}
									</span>
									{!x.current && (
										<button
											type="button"
											className="btn btn-ghost ml-auto"
											onClick={async () => {
												await attempt(() => api.delete(`/sessions/${x.id}`));
												void sessions.reload();
											}}
										>
											End
										</button>
									)}
								</li>
							))}
						</ul>
					)}
				</Loader>
			</Section>
			<p className="px-1 text-muted">
				Wyvern {version}.{' '}
				<a className="link" href="https://docs.astrine.works/wyvern/" target="_blank" rel="noreferrer">
					Documentation
				</a>
			</p>
		</div>
	);
}

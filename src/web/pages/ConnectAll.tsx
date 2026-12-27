import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { ScannedKey, ServerView } from '../../shared/api.ts';
import { each } from '../../shared/each.ts';
import { installCommand } from '../../shared/install.ts';
import { api, type Failure } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { Link } from '../lib/router.tsx';
import { useStore } from '../lib/store.ts';
import { Field } from '../ui/dialogs.tsx';
import { PasswordInput } from '../ui/inputs.tsx';
import { CopyBox, Empty, Section, StateLine, Tabs, Tag } from '../ui/ui.tsx';

const AT_ONCE = 10;
export const needsConnecting = (s: ServerView) => s.state === 'unverified' || s.state === 'auth-failed';

/** Confirms the host keys of many servers and connects to them, in one go. */
export function ConnectAll() {
	const all = useStore((s) => s.servers);
	const [seen, setSeen] = useState<ReadonlySet<number>>(new Set()); // stays listed once connected
	const [keys, setKeys] = useState<ReadonlyMap<number, ScannedKey>>(new Map());
	const [errors, setErrors] = useState<ReadonlyMap<number, string>>(new Map());
	const [left, setLeft] = useState<ReadonlySet<number>>(new Set()); // unticked
	const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
	const asked = useRef(new Set<number>());
	const waiting = all.filter(needsConnecting);
	const [how, setHow] = useState<'password' | 'ready' | null>(null);
	const way = how ?? (waiting.some((s) => s.auth === 'generated') ? 'password' : 'ready');

	const note = (id: number, text?: string) =>
		setErrors((old) => {
			const next = new Map(old);
			if (text === undefined) next.delete(id);
			else next.set(id, text);
			return next;
		});
	const scan = (servers: ServerView[]) =>
		each(servers, AT_ONCE, async (s) => {
			note(s.id);
			try {
				const key = await api.post<ScannedKey>(`/servers/${s.id}/scan`);
				setKeys((old) => new Map(old).set(s.id, key));
			} catch (e) {
				note(s.id, (e as Failure).message);
			}
		});
	const ids = waiting.map((s) => s.id).join();
	useEffect(() => {
		const fresh = waiting.filter((s) => !asked.current.has(s.id));
		if (!fresh.length) return;
		for (const s of fresh) asked.current.add(s.id);
		setSeen((old) => new Set([...old, ...fresh.map((s) => s.id)]));
		void scan(fresh.filter((s) => s.state === 'unverified'));
	}, [ids]);

	const rows = all.filter((s) => seen.has(s.id));
	const targets = waiting.filter((s) => !left.has(s.id) && !busy.has(s.id) && (keys.has(s.id) || s.state === 'auth-failed'));
	const unreachable = waiting.filter((s) => s.state === 'unverified' && errors.has(s.id) && !keys.has(s.id));
	const scanning = waiting.filter((s) => s.state === 'unverified' && !errors.has(s.id) && !keys.has(s.id)).length;
	const known = targets.filter((s) => keys.get(s.id)?.known).length;
	const fresh = targets.filter((s) => s.state === 'unverified').length;
	const publicKeys = new Set(waiting.filter((s) => s.auth === 'generated').map((s) => s.publicKey));

	const connect = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const password = new FormData(e.currentTarget).get('password');
		setBusy(new Set(targets.map((s) => s.id)));
		await each(targets, AT_ONCE, async (s) => {
			note(s.id);
			try {
				if (s.state === 'unverified') await api.post(`/servers/${s.id}/host-key`, { ...keys.get(s.id), wait: password !== null });
				if (password !== null) await api.post(`/servers/${s.id}/install-key`, { password });
				else if (s.state === 'auth-failed') await api.post(`/servers/${s.id}/connect`);
			} catch (err) {
				note(s.id, (err as Failure).message);
			}
			setBusy((old) => new Set([...old].filter((id) => id !== s.id)));
		});
	};

	if (!rows.length) return <Empty>Every server is set up.</Empty>;
	const online = rows.filter((s) => s.state === 'online').length;
	const toggle = (id: number) => {
		const next = new Set(left);
		if (!next.delete(id)) next.add(id);
		setLeft(next);
	};
	return (
		<div className="flex flex-col gap-3 p-3">
			<div className="flex items-center gap-3 px-1">
				<h1 className="text-base font-semibold">Connect servers</h1>
				<span className="text-muted" role="status">
					{online} of {rows.length} online
				</span>
				{!waiting.length && (
					<Link href="/" className="btn btn-primary ml-auto">
						Go to the fleet
					</Link>
				)}
			</div>
			{waiting.length > 0 && (
				<Section title="Let Wyvern in" actions={<Tabs label="How Wyvern gets in" value={way} onChange={setHow} options={[['password', 'Password, once'], ['ready', 'Key is already there']]} />}>
					<form onSubmit={connect} className="flex flex-col items-start gap-3 p-3">
						{way === 'password' ? (
							<>
								<p className="text-muted">Wyvern logs in once to each ticked server to install its key. The password is not stored. If some have another password, they stay in the list and you can try again.</p>
								<Field label="Password">
									<PasswordInput name="password" className="w-70" autoComplete="off" required />
								</Field>
							</>
						) : publicKeys.size === 1 ? (
							<>
								<p className="text-muted">Run this once on each server, as the user Wyvern logs in with. A setup script or cloud-init can do it too.</p>
								<div className="w-full">
									<CopyBox text={installCommand([...publicKeys][0]!)} label="Copy the command" />
								</div>
							</>
						) : (
							<p className="text-muted">{publicKeys.size ? 'Each server has a key of its own, so each needs its own command. Open a server to see it.' : 'The public half of your key is already in authorized_keys.'}</p>
						)}
						{fresh > 0 && (
							<p>
								{known === fresh
									? 'All these host keys are in your ~/.ssh/known_hosts already.'
									: `Check the fingerprints below, or at least a few of them, with what your provider or the servers show.${known ? ` ${known} of ${fresh} are in your ~/.ssh/known_hosts already.` : ''} From then on, Wyvern refuses to connect if one changes.`}
							</p>
						)}
						<div className="flex flex-wrap items-center gap-2">
							<button type="submit" className="btn btn-primary" disabled={!targets.length || busy.size > 0}>
								{fresh ? `Trust and connect ${plural(targets.length, 'server')}` : `Connect ${plural(targets.length, 'server')}`}
							</button>
							{unreachable.length > 0 && (
								<button type="button" className="btn" onClick={() => void scan(unreachable)}>
									Try {plural(unreachable.length, 'unreachable server')} again
								</button>
							)}
							{scanning > 0 && <span className="text-muted">Reading {plural(scanning, 'host key')}</span>}
						</div>
					</form>
				</Section>
			)}
			<div className="panel overflow-x-auto">
				<table className="grid-table">
					<thead>
						<tr>
							<th>
								<input type="checkbox" aria-label="All" checked={!waiting.some((s) => left.has(s.id))} onChange={(e) => setLeft(new Set(e.target.checked ? [] : waiting.map((s) => s.id)))} />
							</th>
							<th>Name</th>
							<th>Address</th>
							<th>Host key</th>
							<th className="wide">Status</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((s) => {
							const key = keys.get(s.id);
							const error = errors.get(s.id);
							const open = needsConnecting(s);
							return (
								<tr key={s.id}>
									<td>
										<input type="checkbox" aria-label={s.name} disabled={!open} checked={!open || !left.has(s.id)} onChange={() => toggle(s.id)} />
									</td>
									<td>
										<Link href={`/servers/${s.id}`} className="font-medium hover:text-accent">
											{s.name}
										</Link>
									</td>
									<td className="text-muted">
										{s.user}@{s.host}
										{s.port !== 22 && `:${s.port}`}
									</td>
									<td>
										<span className="flex items-center gap-2 font-mono text-xs">
											{key?.fingerprint ?? s.hostKey?.fingerprint}
											{key?.known && <Tag>known</Tag>}
										</span>
									</td>
									<td className="wide" title={error}>
										{open && error ? <span className="text-crit">{error}</span> : busy.has(s.id) ? <span className="text-muted">Connecting</span> : s.state === 'unverified' ? <span className="text-muted">{key ? 'Ready' : 'Reading its host key'}</span> : <StateLine server={s} />}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</div>
	);
}

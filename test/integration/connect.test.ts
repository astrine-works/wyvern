import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import type { AuditEntry, Listing, PanelEvent, Process, ServerView } from '../../src/shared/api.ts';
import { ApiFailure, PASSWORD, sleep, Target, TestPanel, until } from '../harness.ts';

const panel = new TestPanel();
let debian: Target;
let alpine: Target;
before(async () => {
	await panel.start();
	await panel.setup();
	debian = new Target('debian');
	alpine = new Target('alpine');
	await Promise.all([debian.booted(), alpine.booted()]);
});
after(async () => {
	await panel.close();
	debian?.stop();
	alpine?.stop();
});

const refused = (code: string, status?: number) => (e: unknown) => e instanceof ApiFailure && e.code === code && (!status || e.status === status);

test('from a fresh install to a shell on a new server', async () => {
	const id = await panel.addServer(debian, 'nopw');
	const v = panel.view(id);
	assert.equal(v.caps?.distroId, 'debian');
	assert.equal(v.caps?.init, 'systemd');
	assert.equal(v.caps?.sudo, 'nopasswd');
	const t = panel.stream(`/ws/servers/${id}/terminal?cols=100&rows=30`);
	await until('the shell', () => t.status.some((s) => s.type === 'open'));
	t.type('stty size; echo user-$(whoami)\r');
	await until('output', () => t.text.includes('user-nopw') && t.text.includes('30 100'));
	t.control({ type: 'resize', cols: 77, rows: 21 });
	t.type('stty size\r');
	await until('the new size', () => t.text.includes('21 77'));
	t.type('exit 3\r');
	await until('the exit code', () => t.status.some((s) => s.type === 'exit' && s.code === 3));
});

test('a login shell that is not POSIX (fish) works', async () => {
	const id = await panel.addServer(debian, 'pw');
	assert.equal(panel.view(id).caps?.sudo, 'password');
	const name = "it's \\ odd $x";
	debian.as('pw', "mkdir -p ~/t; touch ~/t/\"it's \\\\ odd \\$x\"");
	const dir = await panel.get<Listing>(`/servers/${id}/files?path=/home/pw/t`);
	assert.deepEqual(dir.entries.map((e) => e.name), [name]);
	const renamed = `${name} 2`;
	await panel.post(`/servers/${id}/files/rename`, { from: `/home/pw/t/${name}`, to: `/home/pw/t/${renamed}` });
	assert.deepEqual((await panel.get<Listing>(`/servers/${id}/files?path=/home/pw/t`)).entries.map((e) => e.name), [renamed]);
});

test('a busybox system without systemd or sudo', async () => {
	const id = await panel.addServer(alpine, 'plain');
	const v = panel.view(id);
	assert.deepEqual([v.caps?.init, v.caps?.sudo, v.caps?.docker, v.caps?.journal, v.caps?.pkg], ['other', 'none', null, null, 'apk']);
	await until('metrics', () => panel.view(id).sample?.cpu !== null && panel.view(id).sample);
	const list = await panel.get<Process[]>(`/servers/${id}/processes`);
	assert.ok(list.some((p) => p.pid === 1 && /sshd/.test(p.command)));
	await assert.rejects(panel.get(`/servers/${id}/services`), refused('unsupported'));
	await assert.rejects(panel.post(`/servers/${id}/power`, { action: 'reboot', confirm: v.name }), refused('unsupported'));
});

test('a password is used once to install the key', async () => {
	const s = await panel.post<ServerView>('/servers', { name: 'by-password', host: '127.0.0.1', port: alpine.port, user: 'root', jumpId: null, tags: [] });
	await panel.post(`/servers/${s.id}/host-key`, await panel.post(`/servers/${s.id}/scan`));
	await panel.state(s.id, 'auth-failed');
	await assert.rejects(panel.post(`/servers/${s.id}/install-key`, { password: 'nope' }), refused('forbidden'));
	await panel.post(`/servers/${s.id}/install-key`, { password: 'root-secret' });
	await panel.state(s.id, 'online');
	assert.equal(alpine.exec('grep -c wyvern /root/.ssh/authorized_keys').trim(), '1');
	const stored = JSON.stringify(await panel.get<AuditEntry[]>('/audit'));
	assert.ok(!stored.includes('root-secret') && !stored.includes('nope'));
	await panel.delete(`/servers/${s.id}`);
});

test('through a jump host, and offline with it', async () => {
	const jump = panel.running.panel.store.servers().find((s) => s.name === 'debian-nopw')!.id;
	const id = await panel.addServer(alpine, 'root', { name: 'inner', host: alpine.ip, port: 22, jumpId: jump });
	assert.match(alpine.exec('netstat -tn'), new RegExp(`${debian.ip}:\\d+`), 'the connection comes from the jump host');
	await assert.rejects(panel.delete(`/servers/${jump}`), refused('conflict'));
	await panel.delete(`/servers/${id}`);
});

test('a refused login is not retried', async () => {
	const s = await panel.post<ServerView>('/servers', { name: 'refused', host: '127.0.0.1', port: alpine.port, user: 'plain', jumpId: null, tags: [] });
	await panel.post(`/servers/${s.id}/host-key`, await panel.post(`/servers/${s.id}/scan`));
	await panel.state(s.id, 'auth-failed');
	const tries = () => alpine.exec('cat /proc/net/tcp | wc -l; ls /proc | grep -c "^[0-9]"');
	const before = tries();
	const { since } = panel.view(s.id);
	await sleep(4_000);
	assert.equal(panel.view(s.id).since, since);
	assert.equal(tries().split('\n')[0], before.split('\n')[0]);
	await panel.delete(`/servers/${s.id}`);
});

test('going away and coming back shows, with a 20-session burst in between', async () => {
	const id = panel.running.panel.store.servers().find((s) => s.name === 'alpine-plain')!.id;
	// more than MaxSessions at once has to spill over to further connections
	const terminals = Array.from({ length: 20 }, () => panel.stream(`/ws/servers/${id}/terminal`));
	await until('20 shells', () => terminals.every((t) => t.status.some((s) => s.type === 'open')));
	terminals[19]!.type('echo last-$((40+2))\r');
	await until('the last shell', () => terminals[19]!.text.includes('last-42'));
	const states: string[] = [];
	const ws = await panel.events((e: PanelEvent) => e.type === 'server' && e.server.id === id && states.push(e.server.state));
	alpine.docker('pause', alpine.id);
	await panel.state(id, 'offline', 'degraded');
	await until('offline', () => panel.view(id).state === 'offline', 60_000);
	await until('the terminals to notice', () => terminals.every((t) => t.status.some((s) => s.type === 'exit')));
	alpine.docker('unpause', alpine.id);
	await panel.state(id, 'online');
	assert.ok(states.includes('offline') && states.at(-1) === 'online');
	ws.close();
});

test('a changed host key is a hard stop until it is confirmed again', async () => {
	const id = panel.running.panel.store.servers().find((s) => s.name === 'alpine-plain')!.id;
	const old = panel.view(id).hostKey!;
	alpine.exec('rm /etc/ssh/ssh_host_*; ssh-keygen -A');
	alpine.docker('restart', '-t', '1', alpine.id);
	await panel.state(id, 'hostkey-changed');
	const { since, offeredKey } = panel.view(id);
	assert.notEqual(offeredKey!.fingerprint, old.fingerprint);
	await assert.rejects(panel.get(`/servers/${id}/processes`), refused('unreachable'));
	await sleep(3_000);
	assert.equal(panel.view(id).since, since, 'no retry on its own');
	const key = await panel.post<{ fingerprint: string }>(`/servers/${id}/scan`);
	assert.equal(key.fingerprint, offeredKey!.fingerprint);
	await panel.post(`/servers/${id}/host-key`, key);
	await panel.state(id, 'online');
	assert.equal(panel.view(id).offeredKey, null);
});

test('adding a server or exporting a key needs a recent password', async () => {
	const id = panel.running.panel.store.servers().find((s) => s.name === 'debian-nopw')!.id;
	const { id: session } = panel.running.panel.auth.session(panel.cookie.split('=')[1])!;
	// what five minutes do
	const { DatabaseSync } = await import('node:sqlite');
	const db = new DatabaseSync(`${panel.dir}/wyvern.db`);
	db.prepare('UPDATE sessions SET reauth_until = 0 WHERE id = ?').run(session);
	db.close();
	await assert.rejects(panel.post(`/servers/${id}/export-key`), refused('reauth-required'));
	await assert.rejects(panel.post('/servers', { name: 'x', host: 'x', port: 22, user: 'x', tags: [] }), refused('reauth-required'));
	await assert.rejects(panel.post('/reauth', { password: 'wrong' }), refused('forbidden'));
	await panel.post('/reauth', { password: PASSWORD });
	assert.match((await panel.post<{ key: string }>(`/servers/${id}/export-key`)).key, /OPENSSH PRIVATE KEY/);
});

test('a new password ends every session and socket, also a copied one of this browser', async () => {
	const copied = panel.cookie;
	const ws = await panel.events(() => {});
	const closed = once(ws, 'close');
	await panel.post('/password', { password: 'a different long password' });
	assert.equal((await closed)[0], 4401);
	assert.notEqual(panel.cookie, copied);
	assert.ok(Array.isArray(await panel.get('/sessions')));
	const res = await fetch(`${panel.url}/api/sessions`, { headers: { cookie: copied } });
	assert.equal(res.status, 401);
});

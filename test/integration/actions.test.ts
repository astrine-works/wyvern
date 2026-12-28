import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import type { Container, Firewall, Listener, Process, Run, Service, SystemInfo, Tunnel, Update } from '../../src/shared/api.ts';
import { ApiFailure, sleep, Target, TestPanel, until } from '../harness.ts';
import { disposable } from '../targets/run-args.ts';

const panel = new TestPanel();
let debian: Target;
const ids: Record<'nopw' | 'pw' | 'plain', number> = { nopw: 0, pw: 0, plain: 0 };
const SUDO = 'sudo-secret';
before(async () => {
	await panel.start();
	await panel.setup();
	debian = new Target('debian');
	await debian.booted();
	for (const user of Object.keys(ids) as (keyof typeof ids)[]) ids[user] = await panel.addServer(debian, user, { tags: ['all', user] });
});
after(async () => {
	await panel.close();
	debian?.stop();
});
const refused = (code: string) => (e: unknown) => e instanceof ApiFailure && e.code === code;
const lock = (id: number) => panel.delete(`/servers/${id}/sudo`);
const unlock = (id: number) => panel.post(`/servers/${id}/sudo`, { password: SUDO });

test('sudo modes: passwordless, password and none', async () => {
	assert.deepEqual(Object.values(ids).map((id) => panel.view(id).caps?.sudo), ['nopasswd', 'password', 'password']);
	const restart = (id: number) => panel.post(`/servers/${id}/services/demo.service`, { action: 'restart' });
	const pid = () => debian.exec('systemctl show -P MainPID demo.service').trim();
	let before = pid();
	await restart(ids.nopw);
	assert.notEqual(pid(), before);

	await assert.rejects(restart(ids.pw), refused('sudo-required'));
	await assert.rejects(panel.post(`/servers/${ids.pw}/sudo`, { password: 'wrong' }), refused('sudo-wrong'));
	await assert.rejects(restart(ids.pw), refused('sudo-required'), 'a wrong password is not remembered');
	await unlock(ids.pw);
	before = pid();
	await restart(ids.pw);
	assert.notEqual(pid(), before);
	assert.ok(panel.view(ids.pw).sudoUntil! > Date.now());
	await lock(ids.pw);
	await assert.rejects(restart(ids.pw), refused('sudo-required'));

	// sudo reveals that an account may not use it only after the right password
	await assert.rejects(panel.post(`/servers/${ids.plain}/sudo`, { password: 'plain-secret' }), refused('unsupported'));
	assert.equal(panel.view(ids.plain).caps?.sudo, 'none');
	await assert.rejects(restart(ids.plain), refused('unsupported'));
});

test('the sudo password never becomes input of the command, even if sudo does not ask', async () => {
	await unlock(ids.pw);
	debian.exec('mkdir -p /srv/s; rm -f /srv/s/*');
	await panel.put(`/servers/${ids.pw}/file`, { path: '/srv/s/one', content: 'hello', hash: null, sudo: true });
	assert.equal(debian.exec('cat /srv/s/one'), 'hello');
	debian.exec("echo 'pw ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/zz-pw");
	await panel.put(`/servers/${ids.pw}/file`, { path: '/srv/s/two', content: 'world', hash: null, sudo: true });
	assert.equal(debian.exec('cat /srv/s/two'), 'world');
	debian.exec('rm /etc/sudoers.d/zz-pw');
	assert.ok(!debian.exec('ps -eo args; journalctl --no-pager -q').includes(SUDO));
	await lock(ids.pw);
});

test('services: list, detail, failed unit, enable and disable', async () => {
	const base = `/servers/${ids.nopw}/services`;
	const list = await panel.get<Service[]>(base);
	assert.equal(list.find((s) => s.unit === 'broken.service')?.active, 'failed');
	assert.equal(list.find((s) => s.unit === 'demo.service')?.sub, 'running');
	await until('the failed unit to be reported', () => panel.view(ids.nopw).failedUnits?.includes('broken.service'));
	const d = await panel.get<{ file: string; status: string }>(`${base}/demo.service`);
	assert.match(d.file, /ExecStart=\/bin\/sleep infinity/);
	assert.match(d.status, /active \(running\)/);
	await panel.post(`${base}/demo.service`, { action: 'disable' });
	assert.equal((await panel.get<Service[]>(base)).find((s) => s.unit === 'demo.service')?.enabled, 'disabled');
	await panel.post(`${base}/demo.service`, { action: 'enable' });
	await assert.rejects(panel.post(`${base}/no-such.service`, { action: 'start' }), refused('remote'));
	await assert.rejects(panel.post(`${base}/${encodeURIComponent('--all.service')}`, { action: 'stop' }), refused('bad-request'));
});

test('processes: signal, renice, foreign owner and a reused PID', async () => {
	const base = `/servers/${ids.nopw}/processes`;
	const find = async (args: string) => (await panel.get<Process[]>(base)).find((p) => p.command === args);
	debian.exec('nohup sleep 7101 >/dev/null 2>&1 &', 'nopw');
	debian.exec('nohup sleep 7102 >/dev/null 2>&1 &', 'plain');
	const mine = (await until('the process', () => find('sleep 7101')))!;
	const theirs = (await find('sleep 7102'))!;
	assert.deepEqual([mine.user, theirs.user], ['nopw', 'plain']);
	await panel.post(`${base}/renice`, { ...mine, from: 0, to: 5 });
	assert.equal((await find('sleep 7101'))!.nice, 5);
	await panel.post(`${base}/renice`, { ...mine, from: 5, to: -3 });
	assert.equal((await find('sleep 7101'))!.nice, -3);
	await assert.rejects(panel.post(`${base}/signal`, { ...mine, started: mine.started - 1, signal: 'KILL' }), refused('not-found'));
	assert.ok(await find('sleep 7101'), 'a different process with this PID is left alone');
	await panel.post(`${base}/signal`, { ...mine, signal: 'TERM' });
	await panel.post(`${base}/signal`, { ...theirs, signal: 'KILL' });
	await until('both to end', async () => !(await find('sleep 7101')) && !(await find('sleep 7102')));
	await assert.rejects(panel.post(`/servers/${ids.plain}/processes/signal`, { pid: 1, started: 0, user: 'root', signal: 'KILL' }), refused('forbidden'));
});

test('containers: list, stats, actions, shell, logs, with and without sudo', { skip: !disposable && 'needs a disposable machine, see test/targets/run-args.ts' }, async () => {
	await until('dockerd', () => debian.exec('docker info >/dev/null 2>&1 && echo up || true').includes('up'), 60_000);
	debian.exec('tar -C / -c bin/busybox usr/bin/busybox 2>/dev/null | docker import - bb:1 >/dev/null');
	debian.exec(`docker run -d --name web --label com.docker.compose.project=shop --label com.docker.compose.service=web bb:1 /bin/busybox sh -c 'i=0; while :; do i=$((i+1)); echo tick $i; /bin/busybox sleep 1; done'`);
	const id = ids.nopw;
	await panel.running.panel.engine.get(id).probe();
	assert.equal(panel.view(id).caps?.docker, 'sudo');
	const base = `/servers/${id}/containers`;
	const web = async () => (await panel.get<Container[]>(base)).find((c) => c.name === 'web')!;
	const c = await web();
	assert.deepEqual([c.state, c.project, c.service], ['running', 'shop', 'web']);
	assert.match((await panel.get<{ id: string; cpu: string }[]>(`${base}/stats`)).find((s) => s.id === c.id)!.cpu, /%$/);

	const log = panel.stream(`/ws/servers/${id}/logs?container=${c.id}&lines=2`);
	await until('two ticks', () => /tick \d+[\s\S]*tick \d+/.test(log.text));
	log.ws.close();
	await until('docker logs to end on the server', () => !debian.exec('ps -eo args').includes('docker logs'));

	const t = panel.stream(`/ws/servers/${id}/terminal?container=${c.id}`);
	await sleep(500);
	assert.match(JSON.stringify(t.status), /open/);
	t.ws.close();

	await panel.post(base, { ids: [c.id], action: 'stop' });
	assert.equal((await web()).state, 'exited');
	await panel.post(base, { ids: [c.id], action: 'start' });
	assert.equal((await web()).state, 'running');
	await assert.rejects(panel.get(`/servers/${ids.plain}/containers`), refused('unsupported'));
	await panel.running.panel.engine.get(ids.pw).probe();
	await lock(ids.pw);
	await assert.rejects(panel.get(`/servers/${ids.pw}/containers`), refused('sudo-required'));
	debian.exec('docker rm -f web');
});

test('logs: journal by unit, a rotated file, permissions, and nothing left behind', async () => {
	const id = ids.nopw;
	const j = panel.stream(`/ws/servers/${id}/logs?unit=demo.service`);
	await until('the unit log', () => /Started demo\.service|demo\.service/.test(j.text));
	debian.exec('echo first > /tmp/app.log');
	const f = panel.stream(`/ws/servers/${id}/logs?path=/tmp/app.log`);
	await until('the first line', () => f.text.includes('first'));
	debian.exec('mv /tmp/app.log /tmp/app.log.1; echo second > /tmp/app.log');
	await until('the line after rotation', () => f.text.includes('second'));
	f.control({ type: 'pause', paused: true });
	await sleep(200);
	debian.exec('echo third >> /tmp/app.log');
	await sleep(1500);
	assert.ok(!f.text.includes('third'));
	f.control({ type: 'pause', paused: false });
	await until('the held line', () => f.text.includes('third'));
	const secret = panel.stream(`/ws/servers/${ids.plain}/logs?path=/etc/shadow`);
	await until('a refusal', () => secret.status.some((s) => s.type === 'error' && s.error === 'forbidden'));
	const locked = panel.stream(`/ws/servers/${ids.pw}/logs`);
	await until('a password request', () => locked.status.some((s) => s.type === 'error' && s.error === 'sudo-required'));
	j.ws.close();
	f.ws.close();
	await until('the followers to end', () => !/journalctl --follow|tail -n/.test(debian.exec('ps -eo args')));
});

test('a flood is held back and the terminal stays usable', async () => {
	const t = panel.stream(`/ws/servers/${ids.nopw}/terminal`);
	await until('the shell', () => t.status.some((s) => s.type === 'open'));
	t.type('yes wyvern\r');
	await until('some output', () => t.bytes > 1e6);
	t.control({ type: 'pause', paused: true });
	await sleep(1500);
	const { bytes } = t;
	const heap = process.memoryUsage().rss;
	await sleep(2000);
	assert.ok(t.bytes - bytes < 100_000, `${t.bytes - bytes} bytes arrived while paused`);
	assert.ok(process.memoryUsage().rss - heap < 50e6);
	t.control({ type: 'pause', paused: false });
	await until('more output', () => t.bytes > bytes + 1e6);
	t.type('\x03');
	t.type('exit 5\r');
	await until('the exit', () => t.status.some((s) => s.type === 'exit' && s.code === 5));
});

test('fleet run: by tag, live output, exit codes, sudo per host, cancel', async () => {
	const out: string[] = [];
	const ws = await panel.events((e) => e.type === 'run-output' && out.push(e.chunk));
	const all = Object.values(ids);
	const finish = async (r: Run) => until('the run to finish', async () => ((r = await panel.get<Run>(`/runs/${r.id}`)), r.finished && r));
	const r = await finish(await panel.post<Run>('/runs', { serverIds: all, script: 'echo "it\'s $(whoami)"; [ "$(whoami)" != plain ] || exit 4', sudo: false }));
	assert.deepEqual(r.targets.map((t) => [t.output, t.status, t.code]), [["it's nopw\n", 'done', 0], ["it's pw\n", 'done', 0], ["it's plain\n", 'failed', 4]]);
	assert.ok(out.join('').includes("it's pw"));
	const root = await finish(await panel.post<Run>('/runs', { serverIds: all, script: 'whoami', sudo: true }));
	assert.deepEqual(root.targets.map((t) => [t.output, t.status]), [['root\n', 'done'], ['', 'needs-sudo'], ['', 'failed']]);
	const long = await panel.post<Run>('/runs', { serverIds: [ids.nopw], script: 'TOKEN=t0psecret; sleep 7203; echo no', sudo: false });
	await until('it to start', () => debian.exec('ps -eo args').includes('sleep 7203'));
	assert.ok(!debian.exec('ps -eo args', 'plain').includes('t0psecret'), 'other accounts cannot read the script');
	await panel.post(`/runs/${long.id}/cancel`);
	assert.equal((await finish(long)).targets[0]!.status, 'cancelled');
	await until('the script to end', () => !debian.exec('ps -eo args').includes('sleep 7203'));
	const big = await finish(await panel.post<Run>('/runs', { serverIds: [ids.nopw], script: 'head -c 3000000 /dev/zero | tr "\\0" x; echo; echo err >&2', sudo: false }));
	assert.equal(big.targets[0]!.output.length, 512 * 1024);
	assert.ok(big.targets[0]!.truncated && big.targets[0]!.status === 'done');
	ws.close();
});

test('system: users, timers, crontab, updates', async () => {
	const base = `/servers/${ids.nopw}`;
	await panel.put(`${base}/crontab`, { crontab: "5 4 * * * echo 'hi' % there" });
	const info = await panel.get<SystemInfo>(`${base}/system`);
	assert.equal(info.crontab, "5 4 * * * echo 'hi' % there\n");
	assert.ok(info.accounts.find((a) => a.name === 'pw')!.groups.includes('sudo'));
	assert.ok(info.timers.some((t) => t.unit === 'apt-daily.timer'));
	assert.ok(info.cron.some((c) => c.source === '/etc/crontab'));
	assert.ok(Array.isArray(await panel.get<Update[]>(`${base}/updates`)));
	let run = await panel.post<Run>(`${base}/updates`);
	run = await until('the upgrade', async () => ((run = await panel.get<Run>(`/runs/${run.id}`)), run.finished && run), 120_000);
	assert.match(run.targets[0]!.output, /upgraded, .* not upgraded|Err:|E:/);
	assert.equal(debian.exec('ls -d /var/tmp/wyvern-upgrade.* 2>/dev/null || true'), '');
});

test('firewall: turning it on keeps SSH, rules are deleted by content', async () => {
	const base = `/servers/${ids.nopw}/firewall`;
	const rules = async () => (await panel.get<Firewall>(base)).rules;
	assert.equal((await panel.get<Firewall>(base)).active, false);
	await panel.post(base, { active: true });
	const fw = await panel.get<Firewall>(base);
	assert.ok(fw.active && fw.rules.some((r) => r.to === '22/tcp' && r.action === 'ALLOW IN'));
	panel.running.panel.engine.get(ids.nopw).start();
	await panel.state(ids.nopw, 'online');
	await panel.post(`${base}/rules`, { action: 'deny', port: '8080', proto: 'tcp', from: '10.9.0.0/16' });
	await panel.post(`${base}/rules`, { action: 'allow', port: '6000:6010', proto: 'udp' });
	const deny = (await rules()).find((r) => r.to === '8080/tcp')!;
	assert.deepEqual([deny.action, deny.from], ['DENY IN', '10.9.0.0/16']);
	await assert.rejects(panel.post(`${base}/delete`, { ...deny, n: 1 }), refused('conflict'));
	await panel.post(`${base}/delete`, deny);
	assert.ok(!(await rules()).some((r) => r.to === '8080/tcp'));
	await assert.rejects(panel.post(`${base}/rules`, { action: 'allow', port: '22; id', proto: 'tcp' }), refused('bad-request'));
	await assert.rejects(panel.post(`${base}/rules`, { action: 'allow', port: '70000', proto: 'tcp' }), refused('bad-request'));
	await panel.post(base, { active: false });
});

test('listening ports and a tunnel to one of them', async () => {
	debian.exec("mkdir -p /srv/www; echo tunnelled > /srv/www/index.html; busybox httpd -p 127.0.0.1:8099 -h /srv/www");
	const l = (await panel.get<Listener[]>(`/servers/${ids.nopw}/listeners`)).find((x) => x.port === 8099)!;
	assert.deepEqual([l.address, l.process], ['127.0.0.1', 'busybox']);
	const t = await panel.post<Tunnel>(`/servers/${ids.nopw}/tunnels`, { host: '127.0.0.1', port: 8099 });
	assert.equal(await (await fetch(`http://127.0.0.1:${t.localPort}/`)).text(), 'tunnelled\n');
	await panel.delete(`/tunnels/${t.id}`);
	await assert.rejects(fetch(`http://127.0.0.1:${t.localPort}/`));
});

test('alerts fire once, reach the webhook and resolve', async () => {
	const got: { text: string; resolved: boolean }[] = [];
	const hook = createServer((req, res) => {
		let body = '';
		req.on('data', (d) => (body += d)).on('end', () => (got.push(JSON.parse(body)), res.end()));
	});
	await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
	await panel.put('/alerts/channels', { webhook: `http://127.0.0.1:${(hook.address() as { port: number }).port}/`, discord: '', ntfy: '' });
	hook.unref();
	const { alerts } = panel.running.panel;
	const h = panel.running.panel.engine.get(ids.nopw);
	debian.exec('systemctl reset-failed');
	await h.refreshFacts();
	alerts.evaluate();
	debian.exec('systemctl start broken.service || true');
	await h.refreshFacts();
	alerts.saveRule({ kind: 'unit', threshold: 0, minutes: 0, tag: 'nopw', enabled: true });
	alerts.evaluate();
	alerts.evaluate();
	const name = 'debian-nopw: broken.service failed';
	await until('the alert', () => got.some((g) => g.text === name));
	debian.exec('systemctl reset-failed');
	await h.refreshFacts();
	alerts.evaluate();
	await until('the resolution', () => got.some((g) => g.text === `Resolved: ${name}`));
	assert.equal(got.filter((g) => g.text === name).length, 1);
	assert.ok(!JSON.stringify(panel.running.panel.settings.get('channels')).includes('127.0.0.1'), 'webhook URLs are stored sealed');

	// dismissed: hidden and quiet until it clears, then an alert like any other
	const mine = () => alerts.active().find((a) => a.message === 'broken.service failed' && a.serverId === ids.nopw);
	const fail = async () => {
		debian.exec('systemctl start broken.service || true');
		await h.refreshFacts();
		alerts.evaluate();
	};
	const recover = async () => {
		debian.exec('systemctl reset-failed');
		await h.refreshFacts();
		alerts.evaluate();
	};
	await fail();
	await until('the second alert', () => got.filter((g) => g.text === name).length === 2);
	await panel.post('/alerts/dismiss', { keys: [mine()!.key, 'made up'], dismissed: true });
	alerts.evaluate();
	assert.equal(mine()!.dismissed, true);
	await panel.post('/alerts/dismiss', { keys: [mine()!.key], dismissed: false });
	assert.equal(mine()!.dismissed, false);
	await panel.post('/alerts/dismiss', { keys: [mine()!.key], dismissed: true });
	await recover();
	assert.equal(mine(), undefined);
	await fail();
	assert.equal(mine()!.dismissed, false, 'a new failure is a new alert');
	await until('the third alert', () => got.filter((g) => g.text === name).length === 3);
	assert.equal(got.filter((g) => g.text === `Resolved: ${name}`).length, 1, 'a dismissed alert resolves quietly');
	await recover();
	hook.close();
});

test('reboot needs the name and the server comes back', async () => {
	await assert.rejects(panel.post(`/servers/${ids.nopw}/power`, { action: 'reboot', confirm: 'nope' }), refused('bad-request'));
	const boot = debian.exec('systemctl show -P UserspaceTimestampMonotonic; stat -c %Y /proc/1').trim();
	await panel.post(`/servers/${ids.nopw}/power`, { action: 'reboot', confirm: 'debian-nopw' });
	await until('it to go down', () => panel.view(ids.nopw).state === 'offline', 60_000);
	// A container that powers off stays off, where a machine would boot. The panel can lose its session
	// while the rest is still shutting down, and starting a container that still runs does nothing.
	await until('the container to stop', () => !debian.running, 120_000);
	const restarted = Date.now();
	debian.docker('start', debian.id);
	// retries grow further apart the longer the shutdown took
	await until('it to be back', () => panel.view(ids.nopw).state === 'online' && panel.view(ids.nopw).since >= restarted, 90_000);
	assert.notEqual(debian.exec('systemctl show -P UserspaceTimestampMonotonic; stat -c %Y /proc/1').trim(), boot);
});

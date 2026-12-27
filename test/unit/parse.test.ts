// Fixtures are recorded from real systems by scripts/fixtures.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseContainers } from '../../src/server/parse/docker.ts';
import { parseDf, parseSample } from '../../src/server/parse/metrics.ts';
import { parseListeners, parseUfw } from '../../src/server/parse/network.ts';
import { parseProbe } from '../../src/server/parse/probe.ts';
import { parseProcesses } from '../../src/server/parse/processes.ts';
import { parseServices, parseTimers } from '../../src/server/parse/services.ts';
import { parseAccounts, parseCron } from '../../src/server/parse/system.ts';
import { parseUpdates } from '../../src/server/parse/updates.ts';
import { sections } from '../../src/server/parse/metrics.ts';

const all = ['debian', 'ubuntu', 'fedora', 'arch', 'alpine'] as const;
const systemd = all.filter((d) => d !== 'alpine');
const pkg = { debian: 'apt', ubuntu: 'apt', fedora: 'dnf', arch: 'pacman', alpine: 'apk' } as const;
const fixture = (distro: string, name: string) => readFileSync(new URL(`../fixtures/${distro}/${name}.txt`, import.meta.url), 'utf8');

test('numbers and answers that no real server gives are left out', () => {
	const huge = '9'.repeat(400);
	assert.deepEqual(parseDf(`/dev/a ${huge} 1 1 5% /a\n/dev/b 9 ${huge} 1 5% /b\n/dev/c 9 1 1 ${huge}% /c\n/dev/d 9 1 8 5% /d`).map((x) => x.mount), ['/d']);
	const text = fixture('debian', 'sample').replace(/@end\n$/, '');
	assert.ok(parseSample(text, 1000, 5, null));
	assert.equal(parseSample(text.replace(/SwapTotal: *\d+/, `SwapTotal: ${huge}`), 1000, 5, null), null);
	const c = parseProbe(`hostname=${'x'.repeat(10_000)}\ncpus=${huge}\nsudo=maybe\npkg=constructor\ndocker=sudo\ninit=toString\nkernel=6.1`);
	assert.deepEqual([c.hostname, c.cpus, c.sudo, c.pkg, c.docker, c.init, c.kernel], ['', 1, 'none', null, null, 'other', '6.1']);
});

test('made-up accounts and groups cannot use up the memory, real ones are complete', () => {
	const many = parseAccounts('a:x:1:1:g:h:s\n'.repeat(20_000), Array.from({ length: 30_000 }, (_, i) => `g${i}:x:1:a\n`).join(''));
	assert.ok(many.length <= 5000 && many.every((a) => a.groups.length <= 400));
	const [me] = parseAccounts('me:x:7:7:Me:/h:/sh', 'me:x:7:\nadm:x:4:you,me\nsudo:x:27:me\nother:x:8:you');
	assert.deepEqual(me!.groups, ['me', 'adm', 'sudo']);
});

for (const d of all) {
	test(`${d}: probe`, () => {
		const c = parseProbe(fixture(d, 'probe'));
		assert.equal(c.hostname, `${d}-1`);
		assert.equal(c.distroId, d);
		assert.equal(c.pkg, pkg[d]);
		assert.equal(c.init, d === 'alpine' ? 'other' : 'systemd');
		assert.equal(c.journal, d === 'alpine' ? null : 'direct');
		assert.equal(c.procps, d !== 'alpine');
		assert.equal(c.sudo, 'root');
		assert.doesNotMatch(c.distro, /"/);
	});
	test(`${d}: metrics`, () => {
		const text = fixture(d, 'sample').replace(/@end\n$/, '');
		const { sample, counters } = parseSample(text, 1000, 5, null)!;
		assert.equal(sample.cpu, null, 'one reading has no rate');
		assert.ok(sample.memTotal > 1e9 && sample.memUsed > 0 && sample.memUsed < sample.memTotal);
		assert.ok(sample.uptime > 0);
		assert.deepEqual(sample.disks.map((x) => x.mount), ['/'], 'pseudo filesystems and container file mounts are hidden');
		assert.equal(sample.disk, 93);
		const second = parseSample(text, 3000, 5, { ...counters, ts: 1000, total: counters.total - 200, idle: counters.idle - 150, rx: counters.rx - 4000 })!.sample;
		assert.equal(second.cpu, 25);
		assert.equal(second.rx, 2000);
	});
	test(`${d}: processes`, () => {
		const { list, times } = parseProcesses(fixture(d, 'processes'), null);
		const init = list.find((p) => p.pid === 1)!;
		assert.equal(init.user, 'root');
		assert.equal(init.ppid, 0);
		assert.ok(init.rss > 100_000 && init.rss < 1e9);
		assert.equal(init.cpu, null);
		assert.match(init.command, d === 'alpine' ? /sshd/ : /init/);
		const earlier = { uptime: times.uptime - 2, ticks: new Map([...times.ticks].map(([k, v]) => [k, v - 100])) };
		assert.ok(Math.abs(parseProcesses(fixture(d, 'processes'), earlier).list[0]!.cpu! - 50) < 0.01);
	});
	test(`${d}: accounts`, () => {
		const s = sections(fixture(d, 'accounts'));
		const root = parseAccounts(s.passwd!, s.group!).find((a) => a.name === 'root')!;
		assert.equal(root.uid, 0);
		assert.ok(root.groups.includes('root'));
	});
}

test('updates name the package and both versions', () => {
	const ubuntu = parseUpdates('apt', fixture('ubuntu', 'updates'));
	assert.ok(ubuntu.length > 0 && ubuntu.every((u) => /^[a-z0-9][a-z0-9+.:-]+$/.test(u.name) && /\d/.test(u.to) && u.from !== u.to));
	assert.deepEqual(parseUpdates('apt', fixture('debian', 'updates')), []);
	const fedora = parseUpdates('dnf', fixture('fedora', 'updates'));
	assert.ok(fedora.some((u) => u.name === 'dnf5'));
	const arch = parseUpdates('pacman', fixture('arch', 'updates'));
	assert.deepEqual(arch[0], { name: 'base', from: '3-3', to: '3-4' });
	const alpine = parseUpdates('apk', fixture('alpine', 'updates'));
	assert.deepEqual(alpine.find((u) => u.name === 'apk-tools'), { name: 'apk-tools', from: '2.14.13-r0', to: '2.14.15-r0' });
	assert.equal(alpine.length, fixture('alpine', 'updates').trim().split('\n').length);
	const dnf = 'nss.x86_64   3.1-1.fc43  updates\nObsoleting Packages\nold.noarch   1-1   updates\n';
	assert.deepEqual(parseUpdates('dnf', dnf), [{ name: 'nss', from: null, to: '3.1-1.fc43' }]);
});

test('services: states, templates and units that do not exist', () => {
	for (const d of systemd) {
		const list = parseServices(fixture(d, 'services'));
		assert.ok(list.length > 10, d);
		assert.ok(list.every((s) => s.unit.endsWith('.service') && !s.unit.includes('@.')), d);
		assert.ok(list.some((s) => s.unit === 'systemd-journald.service' && s.active === 'active' && s.sub === 'running'), d);
	}
	const debian = parseServices(fixture('debian', 'services'));
	assert.equal(debian.find((s) => s.unit === 'broken.service')?.active, 'failed');
	assert.equal(debian.find((s) => s.unit === 'demo.service')?.enabled, 'enabled');
	assert.ok(!parseServices(fixture('arch', 'services')).some((s) => s.unit === 'display-manager.service'), 'not-found units are hidden');
});

test('timers', () => {
	const timers = parseTimers(fixture('debian', 'timers'));
	assert.ok(timers.some((t) => t.unit === 'apt-daily.timer' && t.activates === 'apt-daily.service' && /\d{4}-\d\d-\d\d/.test(t.next!)));
	assert.equal(parseTimers(fixture('fedora', 'timers'))[0]!.next, null);
});

test('listeners from ss and busybox netstat', () => {
	const arch = parseListeners(fixture('arch', 'listeners'));
	assert.deepEqual(arch.find((l) => l.port === 5353 && l.address === '0.0.0.0'), { proto: 'udp', address: '0.0.0.0', port: 5353, process: 'systemd-resolve', pid: 90 });
	assert.deepEqual(parseListeners(fixture('alpine', 'listeners')), [
		{ proto: 'tcp', address: '::', port: 22, process: 'sshd', pid: 1 },
		{ proto: 'tcp', address: '0.0.0.0', port: 22, process: 'sshd', pid: 1 },
	].sort((a, b) => a.address.localeCompare(b.address)));
	const v6 = 'tcp LISTEN 0 511 [::]:80 [::]:* users:(("nginx",pid=7,fd=6),("nginx",pid=8,fd=6))\ntcp LISTEN 0 1 *:9 *:*\n';
	assert.deepEqual(parseListeners(v6).map((l) => [l.address, l.port, l.process]), [['*', 9, null], ['::', 80, 'nginx']]);
});

test('df: spaces in mounts, bind mounts and network filesystems', () => {
	const disks = parseDf(`Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/sda1 1000 500 400 56% /
/dev/sda1 1000 500 400 56% /srv/bind
nas:/export 2000 100 1900 5% /mnt/my files
tank/data 100 50 50 50% /tank
tmpfs 10 0 10 0% /run
/dev/loop3 10 10 0 100% /snap/core/1
`);
	assert.deepEqual(disks.map((d) => [d.mount, d.pct]), [['/', 56], ['/mnt/my files', 5], ['/tank', 50]]);
});

test('a process name cannot forge a field or a section', () => {
	const stat = (pid: number, comm: string) => `${pid} (${comm}) S 1 1 1 0 -1 0 0 0 0 0 10 5 0 0 20 0 1 0 777 1000 25 0 0`;
	const { list } = parseProcesses(`@page\n4096\n@up\n10 10\n@stat\n${stat(5, 'a) R 9 (b')}\n@ps\n  5 bob  evil\n@stat\n  6 root  x\n`, null);
	assert.deepEqual(list.map((p) => [p.pid, p.state, p.ppid, p.started, p.user]), [[5, 'S', 1, 777, 'bob']]);
});

test('a hostile server cannot stall the panel or smuggle in a value that is not a number', () => {
	const good = (load: string, df: string, net: string) => `@stat\ncpu 1 2 3 4 5 6 7 8\n@mem\nMemTotal: 100 kB\nMemAvailable: 50 kB\n@load\n${load}\n@up\n10.5 1\n@net\n${net}\n@df\n${df}\n`;
	assert.ok(parseSample(good('1 2 3', '', ''), 1, 1, null));
	assert.equal(parseSample(good('foo 2 3', '', ''), 1, 1, null), null);
	assert.equal(parseSample(good('1 2 3', '', 'eth0: x x x x x x x x x'), 1, 1, null), null);
	const long = `x${' '.repeat(900_000)}`;
	const start = performance.now();
	parseSample(good('1 2 3', `${long}\n${`${'1 '.repeat(2000)}\n`.repeat(200)}`, '\n'.repeat(900_000)), 1, 1, null);
	for (const p of ['apt', 'dnf', 'pacman', 'apk', 'zypper'] as const) parseUpdates(p, `${long}\n${'a-1'.repeat(300_000)} [upgradable from: x`);
	parseServices(`@units\n${long}\n${'.service'.repeat(100_000)}`);
	parseListeners(`tcp ${long}\ntcp ${'1'.repeat(900_000)}`);
	parseUfw(`[ 1] ${long}A${long}`);
	parseAccounts(`a:x:1:1:${',x'.repeat(400_000)}:/:/bin/sh`, '');
	assert.ok(performance.now() - start < 1500, `took ${Math.round(performance.now() - start)} ms`);
});

test('a process may put newlines and markers in its name', () => {
	const stat = (pid: number, comm: string) => `${pid} (${comm}) S 1 1 1 0 -1 0 0 0 0 0 10 5 0 0 20 0 1 0 777 1000 25 0 0`;
	const { list } = parseProcesses(`@page\n4096\n@up\n10 10\n@stat\n${stat(5, 'a\n@ps\nb')}\n${stat(6, 'next')}\n@ps\n  5 bob  evil\n  6 bob  next\n`, null);
	assert.deepEqual(list.map((p) => [p.pid, p.started]), [[5, 777], [6, 777]]);
});

test('containers: compose labels and pause', () => {
	const line = JSON.stringify({ ID: 'a'.repeat(64), Names: 'shop-web-1', Image: 'nginx', State: 'running', Status: 'Up 2 hours', Ports: '80/tcp', Labels: 'x=a=b,com.docker.compose.project=shop,com.docker.compose.service=web' });
	const [c] = parseContainers(`${line}\n`);
	assert.equal(c!.project, 'shop');
	assert.equal(c!.service, 'web');
	assert.equal(parseContainers('{"ID":"b","Labels":""}')[0]!.project, null);
});

test('ufw rules', () => {
	const text = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere
[ 2] 80,443/tcp                 DENY IN     10.0.0.0/8                 # office
[12] 22/tcp (v6)                LIMIT IN    Anywhere (v6)
`;
	const f = parseUfw(text);
	assert.equal(f.active, true);
	assert.deepEqual(f.rules.map((r) => [r.n, r.to, r.action, r.from.slice(0, 12)]), [[1, '22/tcp', 'ALLOW IN', 'Anywhere'], [2, '80,443/tcp', 'DENY IN', '10.0.0.0/8'], [12, '22/tcp (v6)', 'LIMIT IN', 'Anywhere (v6']]);
	assert.deepEqual(parseUfw('Status: inactive\n'), { active: false, rules: [] });
});

test('cron keeps jobs and drops comments and variables', () => {
	const f = '/etc/crontab\t';
	assert.deepEqual(parseCron([`${f}# a comment`, `${f}PATH=/bin`, `${f}17 * * * * root run`, `${f}@reboot root boot`, ''].join('\n')).map((c) => c.line), ['17 * * * * root run', '@reboot root boot']);
});

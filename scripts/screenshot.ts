// Takes the pictures for the README and astrine.works from made-up data. No server is contacted.
// Run after a build: node scripts/screenshot.ts [folder]
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { Hono } from 'hono';
import { getRequestListener } from '@hono/node-server';
import { chromium } from 'playwright';
import { serveWeb } from '../src/server/http/static.ts';
import type { Alert, AuditEntry, PanelEvent, Sample, ServerView } from '../src/shared/api.ts';

process.chdir(new URL('..', import.meta.url).pathname);
const out = process.argv[2] ?? 'docs/images';
mkdirSync(out, { recursive: true });
const now = Date.now();
const GB = 1024 ** 3;
const DAY = 86_400_000;

// name, tags, cpu, memory, disk, load, days up, updates
const rows: [string, string[], number, number, number, number, number, number][] = [
	['api-1', ['production', 'api'], 34, 58, 44, 1.42, 61, 0],
	['api-2', ['production', 'api'], 29, 55, 43, 1.18, 61, 0],
	['backup', ['storage'], 3, 21, 72, 0.08, 143, 4],
	['cache-1', ['production'], 11, 67, 18, 0.35, 88, 0],
	['ci-runner', ['build'], 0, 0, 0, 0, 0, 0],
	['db-1', ['production', 'db'], 41, 74, 63, 2.31, 102, 0],
	['db-2', ['production', 'db'], 22, 71, 91, 1.04, 102, 0],
	['mail', ['services'], 4, 38, 35, 0.12, 27, 3],
	['staging', ['staging'], 8, 46, 52, 0.27, 9, 0],
	['web-1', ['production', 'web'], 17, 41, 39, 0.66, 31, 0],
	['web-2', ['production', 'web'], 19, 42, 39, 0.71, 31, 0],
	['web-3', ['production', 'web'], 15, 40, 38, 0.58, 31, 0],
];
let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const wave = (base: number, spread: number, n = 30) => Array.from({ length: n }, (_, i) => Math.max(0, base + Math.sin(i / 3 + base) * spread * 0.5 + (random() - 0.5) * spread));

const servers: ServerView[] = rows.map(([name, tags, cpu, mem, disk, load, days, updates], i) => {
	const down = name === 'ci-runner';
	const total = (i % 3 ? 8 : 16) * GB;
	const sample: Sample = {
		ts: now, rtt: 24, cpu, mem, memUsed: (total * mem) / 100, memTotal: total, swapUsed: 0, swapTotal: 2 * GB, disk,
		disks: [{ mount: '/', device: '/dev/vda1', total: 160 * GB, used: 1.6 * disk * GB, pct: disk }],
		load: [load, load * 0.9, load * 0.85], rx: cpu * 41_000, tx: cpu * 96_000, uptime: (days * DAY) / 1000,
	};
	return {
		id: i + 1, name, host: `203.0.113.${i + 10}`, port: 22, user: 'deploy', jumpId: null, tags, auth: 'generated', publicKey: '', state: down ? 'offline' : 'online',
		detail: down ? '203.0.113.14:22 did not answer' : null, since: now - (down ? 4 * 60_000 : days * DAY), hostKey: null, offeredKey: null,
		caps: { hostname: name, distro: 'Debian GNU/Linux 13 (trixie)', distroId: 'debian', kernel: '6.12.48+deb13-amd64', arch: 'x86_64', cpus: 4, init: 'systemd', pkg: 'apt', docker: 'sudo', journal: 'direct', ufw: true, tmux: true, crontab: true, procps: true, sudo: 'password' },
		sample: down ? null : sample, spark: wave(cpu, Math.max(3, cpu * 0.7)), failedUnits: name === 'mail' ? ['certbot.service'] : [], updates, rebootRequired: false, certs: [], sudoUntil: null,
	};
});
const alert = (id: string, message: string, severity: Alert['severity'], minutes: number): Alert => {
	const s = servers.find((x) => x.name === id)!;
	return { key: `${id} ${message}`, kind: 'disk', serverId: s.id, serverName: id, message, severity, since: now - minutes * 60_000, dismissed: false };
};
const alerts = [alert('ci-runner', 'offline', 'crit', 4), alert('db-2', 'disk / 91%', 'warn', 38), alert('mail', 'certbot.service failed', 'warn', 190)];
const entry = (id: number, minutes: number, server: string, action: string, detail: string): AuditEntry => ({ id, ts: now - minutes * 60_000, serverId: servers.find((s) => s.name === server)?.id ?? null, serverName: server || null, action, detail, ok: true, ip: '127.0.0.1' });
const audit = [
	entry(6, 3, 'web-1', 'service.restart', 'nginx.service'),
	entry(5, 14, 'db-1', 'terminal.open', ''),
	entry(4, 41, 'web-2', 'file.save', '/etc/nginx/nginx.conf'),
	entry(3, 65, 'backup', 'updates.install', ''),
	entry(2, 130, '', 'login', ''),
];
const metrics = Array.from({ length: 180 }, (_, i) => {
	const p = (f: number, a: number, b: number) => a + Math.sin(i / f) * b + random() * b * 0.6;
	return [now - (180 - i) * 20_000, p(14, 17, 6), p(60, 41, 1.5), 39, p(20, 0.66, 0.2), p(11, 700_000, 260_000), p(13, 1_600_000, 500_000)];
});

const app = new Hono();
app.get('/api/status', (c) => c.json({ status: 'ok', user: 'owner', reauthUntil: 0 }));
app.get('/api/audit', (c) => c.json(audit));
app.get('/api/servers/:id/metrics', (c) => c.json(metrics));
app.get('*', serveWeb());
const http = createServer(getRequestListener(app.fetch as Parameters<typeof getRequestListener>[0]));
await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
await page.routeWebSocket('**/ws/events', (ws) => ws.send(JSON.stringify({ type: 'hello', version: '0.1.0', servers, alerts, tunnels: [] } satisfies PanelEvent)));
for (const [name, path] of [['fleet', '/'], ['server', `/servers/${servers.find((s) => s.name === 'web-1')!.id}`], ['servers', '/servers']] as const) {
	await page.goto(url + path);
	await page.getByText('web-1').first().waitFor();
	if (name === 'servers') for (const n of ['web-1', 'web-2', 'web-3']) await page.getByLabel(`Select ${n}`).check();
	await page.waitForTimeout(500);
	await page.screenshot({ path: `${out}/${name}.png` });
}
await browser.close();
http.close();

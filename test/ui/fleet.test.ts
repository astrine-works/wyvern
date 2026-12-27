/** 75 servers: added from a pasted list, connected at once and managed together, in a real browser. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, test } from 'node:test';
import { type Browser, chromium, type Page } from 'playwright';
import { failure, Target, TestPanel, until } from '../harness.ts';

const MANY = 75;
const ODD = [10, 20]; // these have another user, with another password
// published here like the port of every other target: not every machine can reach a container by its own address
const FIRST = 12_000 + Math.floor(Math.random() * 7_000);
const out = 'test/ui/out';
const panel = new TestPanel();
let fleet: Target;
let browser: Browser;
let page: Page;
const problems: string[] = [];
const shot = (name: string) => page.screenshot({ path: `${out}/${name}.png` });
const online = () => panel.running.panel.views().filter((s) => s.state === 'online').length;
const nav = (name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

before(async () => {
	mkdirSync(out, { recursive: true });
	execFileSync('node', ['scripts/build.mjs'], { stdio: 'ignore' });
	await panel.start();
	await panel.setup();
	fleet = new Target('fleet', 'fleet', ['--memory=1500m', '--memory-swap=1500m', '--pids-limit=2000', '-p', `127.0.0.1:${FIRST}-${FIRST + MANY - 1}:2001-${2000 + MANY}`, '-e', `SERVERS=${MANY}`]);
	await until('75 servers to listen', () => Number(fleet.exec('ps | grep -c "[s]shd -p" || true')) === MANY, 60_000);
	browser = await chromium.launch();
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const [name, ...value] = panel.cookie.split('=');
	await context.addCookies([{ name: name!, value: value.join('='), url: panel.url }]);
	page = await context.newPage();
	page.setDefaultTimeout(20_000);
	page.on('pageerror', (e) => problems.push(e.message));
	await page.goto(`${panel.url}/servers/new`);
});
after(async () => {
	await browser?.close();
	await panel.close();
	fleet?.stop();
});
afterEach(async (t) => {
	const name = failure(t);
	if (name) await shot(name);
});

test('paste a list, check the keys, connect them all', async () => {
	const list = Array.from({ length: MANY }, (_, i) => `node-${i + 1} ${ODD.includes(i + 1) ? 'other@' : ''}127.0.0.1:${FIRST + i} #${i < 50 ? 'web' : 'db'}`);
	await page.getByRole('button', { name: 'Many' }).click();
	await page.getByLabel('Servers', { exact: true }).fill(`${list.join('\n')}\nwhat is this:line`);
	await page.getByText(`Found ${MANY} new servers`).waitFor();
	await page.getByText('1 line not understood').waitFor();
	await page.getByLabel('User', { exact: true }).fill('ops');
	await page.getByLabel('Tags for all of them').fill('fleet');
	await shot('many-add');
	const began = Date.now();
	await page.getByRole('button', { name: `Add ${MANY} servers` }).click();

	await page.getByRole('button', { name: `Trust and connect ${MANY} servers` }).waitFor();
	assert.equal(new Set(await page.locator('tbody td:nth-child(4)').allInnerTexts()).size, MANY, 'each has a key of its own');
	await shot('many-check');
	await page.getByLabel('Password', { exact: true }).fill('ops-secret');
	await page.getByRole('button', { name: `Trust and connect ${MANY} servers` }).click();
	await page.getByText(`${MANY - 2} of ${MANY} online`).waitFor({ timeout: 90_000 });
	await page.getByText('did not accept that password').first().waitFor();
	await shot('many-two-left');
	await page.getByLabel('Password', { exact: true }).fill('other-secret');
	await page.getByRole('button', { name: /connect 2 servers/ }).click();
	await page.getByText(`${MANY} of ${MANY} online`).waitFor();
	console.log(`all ${MANY} online ${((Date.now() - began) / 1000).toFixed(1)} s after "Add"`);
	await page.getByRole('link', { name: 'Go to the fleet' }).click();
});

test('the fleet page: live, sorted, filtered, and light on the panel', async () => {
	const rows = page.locator('tbody tr');
	await until('every row to have readings', async () => (await page.locator('tbody td:nth-child(2):has-text("%")').count()) === MANY, 30_000);
	await shot('many-fleet');
	const names = () => page.locator('tbody td:first-child').allInnerTexts();
	assert.deepEqual((await names()).slice(0, 3).map((s) => s.trim()), ['node-1', 'node-2', 'node-3']);
	await page.getByRole('button', { name: 'Name' }).click();
	assert.equal((await names())[0]!.trim(), `node-${MANY}`);
	await page.getByRole('button', { name: 'db', exact: true }).click();
	assert.equal(await rows.count(), MANY - 50);
	await page.getByRole('button', { name: 'db', exact: true }).click();
	await page.getByLabel('Filter servers').fill('node-7 fleet');
	assert.equal(await rows.count(), 7); // 7 and 70 to 75
	await page.getByRole('button', { name: 'Clear' }).click();

	// real time on purpose: this measures what a live page costs
	const cpu = process.cpuUsage();
	const busy = await page.evaluate(async () => {
		let ms = 0;
		new PerformanceObserver((l) => l.getEntries().forEach((e) => (ms += e.duration))).observe({ type: 'longtask' });
		await new Promise((r) => setTimeout(r, 15_000));
		return ms;
	});
	const used = process.cpuUsage(cpu);
	const share = (used.user + used.system) / 1e6 / 15;
	console.log(`watching ${MANY} live: panel ${(share * 100).toFixed(1)}% of a core, ${Math.round(process.memoryUsage.rss() / 1e6)} MB; the page was blocked for ${Math.round(busy)} ms of 15 s`);
	assert.ok(share < 0.5, `the panel uses ${share} of a core`);
	assert.ok(busy < 1500, `the page was blocked for ${busy} ms`);
});

test('one command as root on all of them, with one password for most', async () => {
	await nav('Servers');
	await page.getByLabel('Select all').check();
	await page.getByText(`${MANY} selected`).waitFor();
	await shot('many-selected');
	await page.getByRole('button', { name: 'Run a command' }).click();
	await page.getByLabel('Script').fill('id -un; [ "$SUDO_USER" = other ] && exit 3 || true');
	await page.getByLabel('As root').check();
	await page.getByRole('button', { name: `Run on ${MANY} servers` }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Run' }).click();
	const sudo = page.getByRole('dialog').filter({ hasText: 'This needs root' });
	await sudo.getByLabel(/Sudo password/).fill('ops-secret');
	await sudo.getByRole('button', { name: 'Continue', exact: true }).click();
	await sudo.getByText('2 servers did not accept it').waitFor({ timeout: 60_000 });
	await shot('many-sudo');
	await sudo.getByLabel(/Sudo password/).fill('other-secret');
	await sudo.getByRole('button', { name: 'Continue', exact: true }).click();
	await page.getByText(`${MANY - 2} of ${MANY} done`).first().waitFor({ timeout: 60_000 });
	await page.getByRole('button', { name: 'Run again on the 2 that failed' }).waitFor();
	assert.match(await page.locator('details').first().innerText(), /node-[12]0[\s\S]*Failed/, 'what failed comes first');
	await shot('many-run');
	const [run] = panel.running.panel.runs.list();
	assert.ok(panel.running.panel.runs.get(run!.id).targets.every((t) => t.output === 'root\n'));
});

test('tags and removal for a selection', async () => {
	await nav('Servers');
	await page.getByLabel(/^Filter by name/).fill('db');
	await page.getByLabel('Select all').check();
	await page.getByRole('button', { name: 'Tags' }).click();
	await page.getByRole('dialog').getByLabel('Add', { exact: true }).fill('storage');
	await page.getByRole('dialog').getByLabel('fleet').check();
	await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
	await page.getByText(`Changed the tags of ${MANY - 50} servers`).waitFor();
	const tags = panel.running.panel.store.servers().map((s) => s.tags.join(' '));
	assert.deepEqual([tags.filter((t) => t === 'db storage').length, tags.filter((t) => t === 'fleet web').length], [MANY - 50, 50]);

	await page.getByLabel(/^Filter by name/).fill('node-75');
	await page.getByText('1 selected').waitFor();
	await page.getByRole('group', { name: 'With the selected servers' }).getByRole('button', { name: 'Remove' }).click();
	await page.getByRole('dialog').getByLabel('Type remove 1 to confirm').fill('remove 1');
	await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
	await page.getByText('Removed 1 server').waitFor();
	assert.equal(panel.running.panel.store.servers().length, MANY - 1);
	await nav('Sites');
	await page.getByText(/^No nginx.*node-1, .*node-74\.$/).waitFor({ timeout: 60_000 });
});

test('all of them go away at once: few messages, and they come back alone', async () => {
	const messages: { text: string; resolved: boolean; alerts: object[] }[] = [];
	const hook = createServer((req, res) => {
		let text = '';
		req.on('data', (d) => (text += d)).on('end', () => (messages.push(JSON.parse(text)), res.end()));
	});
	await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
	hook.unref(); // or a failure below keeps the process alive for good
	const active = () => panel.running.panel.alerts.active();
	// the container sees the disk of the machine that runs the tests, which may well be full
	for (const r of await panel.get<{ id: number; kind: string }[]>('/alerts/rules')) await panel.delete(`/alerts/rules/${r.id}`);
	assert.deepEqual(active(), []);
	await panel.put('/alerts/channels', { webhook: `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`, discord: '', ntfy: '' });
	await panel.post('/alerts/rules', { kind: 'offline', threshold: 0, minutes: 0, tag: null, enabled: true });
	await nav('Fleet');
	fleet.docker('stop', '-t', '0', fleet.id);
	await until('an alert for each', () => active().length === MANY - 1, 60_000);
	await page.getByRole('button', { name: 'offline' }).filter({ hasText: String(MANY - 1) }).waitFor();
	await shot('many-offline');
	fleet.docker('start', fleet.id); // on the same address, with the same host keys
	await until('all to be back', () => online() === MANY - 1, 120_000);
	const told = (resolved: boolean) => messages.filter((m) => m.resolved === resolved).reduce((n, m) => n + m.alerts.length, 0);
	await until('an all-clear for each', () => told(true) === MANY - 1, 30_000);
	console.log(`${messages.length} messages: ${messages.map((m) => m.text.split('\n')[0]).join(' | ')}`);
	assert.equal(told(false), MANY - 1);
	assert.ok(messages.length <= 16, `${messages.length} messages`);
	hook.close();
	assert.deepEqual(problems, []);
});

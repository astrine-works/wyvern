// The built web app in a real browser, against the real panel and real servers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { after, afterEach, before, test } from 'node:test';
import { type Browser, chromium, type Page } from 'playwright';
import { totp } from '../../src/server/crypto.ts';
import { FakeGitHub } from '../github.ts';
import { failure, PASSWORD, sleep, Target, TestPanel, until } from '../harness.ts';

const out = 'test/ui/out';
const panel = new TestPanel();
let hub: FakeGitHub;
let debian: Target;
let browser: Browser;
let page: Page;
const problems: string[] = [];

before(async () => {
	mkdirSync(out, { recursive: true });
	execFileSync('node', ['scripts/build.mjs'], { stdio: 'ignore' });
	hub = await new FakeGitHub().start();
	panel.github = hub.app;
	await panel.start();
	debian = new Target('debian', 'web-1');
	await debian.booted();
	browser = await chromium.launch();
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
	page = await context.newPage();
	page.setDefaultTimeout(15_000);
	page.on('pageerror', (e) => problems.push(e.message));
	page.on('console', (m) => m.type() === 'error' && !/status of (4\d\d|503)/.test(m.text()) && problems.push(m.text()));
});
after(async () => {
	await browser?.close();
	await panel.close();
	hub.stop();
	debian?.stop();
});
const shot = (name: string) => page.screenshot({ path: `${out}/${name}.png` });
afterEach(async (t) => {
	const name = failure(t);
	if (name) await shot(name);
});
const secret = { value: '' };
const terminalText = () => page.locator('.xterm-rows').first().innerText();

test('setup with password and authenticator', async () => {
	await page.goto(panel.running.setupUrl!);
	secret.value = (await page.getByTestId('secret').innerText()).trim();
	await page.getByLabel('Name').fill('owner');
	await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
	await page.getByLabel('Repeat the password').fill(PASSWORD);
	await page.getByLabel('6-digit code').fill(totp(secret.value, Math.floor(Date.now() / 30_000)));
	await shot('setup');
	await page.getByRole('button', { name: 'Finish setup' }).click();
	await page.getByText('No servers yet').waitFor();
	assert.ok(!page.url().includes('#'), 'the token leaves the address bar');
});

test('add a server: key, command, fingerprint, online', async () => {
	await page.getByRole('link', { name: 'Add a server' }).click(); // on the empty fleet page
	await page.getByLabel('Address', { exact: true }).fill('127.0.0.1');
	await page.getByLabel('Port', { exact: true }).fill(String(debian.port));
	await page.getByLabel('User', { exact: true }).fill('pw');
	await page.getByLabel('Name', { exact: true }).fill('web-1');
	await page.getByLabel('Tags').fill('web prod');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByRole('button', { name: 'Copy the command' }).click();
	const printed = debian.as('pw', await page.evaluate(() => navigator.clipboard.readText()));
	const shown = (await page.locator('code', { hasText: 'SHA256:' }).last().innerText()).trim();
	assert.ok(printed.includes(shown), 'the command prints the fingerprint the page shows');
	await shot('connect');
	await page.getByRole('button', { name: 'It matches, connect' }).click();
	await page.getByText('Online').waitFor();
	await page.getByText('Debian GNU/Linux 13').waitFor();
});

test('a terminal survives moving between pages, splits and warns before closing', async () => {
	await page.getByRole('navigation', { name: 'Server' }).getByRole('link', { name: 'Terminal' }).click();
	await page.locator('.xterm-helper-textarea').waitFor({ state: 'attached' });
	await until('the prompt', async () => /pw@|web-1|>/.test(await terminalText()));
	await page.keyboard.type('echo marker-(math 40 + 2)\n');
	await until('fish to answer', async () => (await terminalText()).includes('marker-42'));
	await page.keyboard.press('Control+k');
	assert.equal(await page.getByRole('dialog').count(), 0, 'a focused terminal keeps Ctrl K');
	await page.keyboard.press('Control+c');
	await page.getByRole('link', { name: 'Fleet', exact: true }).click();
	await page.getByRole('link', { name: 'web-1' }).first().click();
	await page.getByRole('navigation', { name: 'Server' }).getByRole('link', { name: 'Terminal' }).click();
	await until('the scrollback', async () => (await terminalText()).includes('marker-42'));
	await page.getByRole('button', { name: 'Split right' }).click();
	await until('two panes', async () => (await page.locator('.xterm').count()) === 2);
	await shot('terminal');
	await page.getByRole('button', { name: 'Close shell' }).click();
	await page.getByRole('dialog').getByText('still running').waitFor();
	await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
	await until('the panes to close', async () => (await page.locator('.xterm').count()) === 0);
	await until('the shells to end on the server', () => !/pts.*fish/.test(debian.exec('ps -u pw -o tty=,args= || true')));
});

test('files: open, edit, save and see another change; hostile names stay text', async () => {
	debian.exec(`cd ~pw && printf 'server {\\r\\n  listen 80;\\r\\n}\\r\\n' > site.conf && touch '<img src=x onerror=window.pwned=1>' && chown pw: *`);
	await page.getByRole('navigation', { name: 'Server' }).getByRole('link', { name: 'Files' }).click();
	await page.getByText('<img src=x onerror=window.pwned=1>').waitFor();
	assert.equal(await page.evaluate(() => (window as { pwned?: number }).pwned), undefined);
	await shot('files');
	await page.getByRole('link', { name: 'site.conf' }).click();
	const editor = page.locator('.cm-content');
	await editor.waitFor();
	await editor.press('Control+End');
	await page.keyboard.type('# end');
	await page.getByText('Unsaved').waitFor();
	await shot('editor');
	await page.keyboard.press('Control+s');
	await page.getByText('Unsaved').waitFor({ state: 'detached' });
	assert.equal(debian.exec('cat ~pw/site.conf'), 'server {\r\n  listen 80;\r\n}\r\n# end');
	debian.exec('echo changed > ~pw/site.conf');
	await page.keyboard.type('!');
	await page.keyboard.press('Control+s');
	await page.getByText('This file changed on the server').waitFor();
	await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
	assert.equal(debian.exec('cat ~pw/site.conf'), 'changed\n');
	await page.getByRole('navigation', { name: 'Server' }).getByRole('link', { name: 'Overview' }).click();
	await page.goBack();
	await until('the draft to come back', async () => (await editor.innerText()).includes('# end!'));
	await page.getByRole('button', { name: 'Close the editor' }).click();
	await page.getByRole('button', { name: 'Discard' }).click();
	await page.locator('input[type=file]').setInputFiles({ name: 'up load.txt', mimeType: 'text/plain', buffer: Buffer.from('uploaded') });
	await page.getByRole('link', { name: 'up load.txt' }).waitFor();
	assert.equal(debian.exec("cat ~pw/'up load.txt'"), 'uploaded');
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Download up load.txt' }).click();
	assert.equal((await download).suggestedFilename(), 'up load.txt');
});

test('services: the sudo prompt appears once and the action follows', async () => {
	await page.getByRole('navigation', { name: 'Server' }).getByRole('link', { name: 'Services' }).click();
	await page.getByLabel('Filter services').fill('demo');
	await page.getByRole('link', { name: 'demo' }).click();
	const pid = () => debian.exec('systemctl show -P MainPID demo.service').trim();
	const before = pid();
	await page.getByRole('button', { name: 'Restart' }).click();
	await page.getByLabel(/Sudo password/).fill('wrong');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByText('did not accept that password').waitFor();
	await page.getByLabel(/Sudo password/).fill('sudo-secret');
	await page.getByRole('button', { name: 'Continue' }).click();
	await page.getByText('restart demo.service: done').waitFor();
	assert.notEqual(pid(), before);
	await page.getByRole('button', { name: 'Lock sudo' }).waitFor();
	await shot('services');
});

test('every other tab renders', async () => {
	const nav = page.getByRole('navigation', { name: 'Server' });
	for (const [tab, text] of [['Processes', '/sbin/init'], ['Logs', 'demo.service'], ['Network', 'sshd'], ['System', 'Package updates'], ['Overview', 'Kernel']] as const) {
		await nav.getByRole('link', { name: tab }).click();
		await page.getByText(text).first().waitFor();
		await page.waitForTimeout(400);
		await shot(tab.toLowerCase());
	}
});

test('the palette jumps by keyboard alone', async () => {
	await page.keyboard.press('Control+k');
	await page.getByRole('combobox').fill('audit');
	await page.keyboard.press('Enter');
	await page.getByRole('heading', { name: 'Audit log' }).waitFor();
	await page.getByText('restart demo.service', { exact: false }).or(page.getByText('Restart demo.service')).first().waitFor();
	await shot('audit');
	await page.keyboard.press('Control+k');
	await page.keyboard.type('web-1 logs');
	await page.keyboard.press('Enter');
	await page.waitForURL(/servers\/\d+\/logs/);
});

test('run a snippet on a tag', async () => {
	await page.getByRole('link', { name: 'Run', exact: true }).click();
	await page.getByLabel('Script').fill('echo hello from $(hostname)');
	await page.getByRole('button', { name: 'Save as snippet' }).click();
	await page.getByRole('dialog').getByLabel('Name').fill('Greeting');
	await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
	await page.getByRole('button', { name: 'Greeting', exact: true }).waitFor();
	await page.getByRole('group', { name: 'Select by tag' }).getByRole('button', { name: 'prod' }).click();
	await page.getByRole('button', { name: 'Run on 1 server' }).click();
	await page.getByText('hello from web-1').waitFor();
	await shot('run');
});

test('repos: find, commit, switch branch and deploy', async () => {
	debian.as('nopw', 'git init -q --bare -b main /tmp/hub.git && chmod -R a+rwX /tmp/hub.git');
	debian.as('pw', `git config --global safe.directory '*'; mkdir -p ~/shop; cd ~/shop; git init -q -b main .; git config user.name Dev; git config user.email dev@example.com; echo one > price.txt; git add .; git commit -qm 'Set <b>prices</b>'; git remote add origin /tmp/hub.git; git push -q -u origin main; echo two > price.txt; echo new > '<img src=x onerror=window.pwned=1>'`);
	await page.getByRole('link', { name: 'Repos', exact: true }).click();
	await page.getByRole('button', { name: 'Find repos' }).click();
	await page.getByRole('dialog').getByText('/home/pw/shop').click();
	await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
	await page.getByText('2 changed').waitFor();
	await shot('repos');
	await page.getByRole('link', { name: 'shop', exact: true }).click();
	await page.getByText('Set <b>prices</b>').waitFor();
	const nav = page.getByRole('navigation', { name: 'Repo', exact: true });
	await nav.getByRole('link', { name: /Changes/ }).click();
	await page.getByText('+two').waitFor();
	await page.getByRole('checkbox', { name: /onerror/ }).click();
	await page.getByLabel('Message').fill('Raise prices');
	await sleep(300);
	await shot('repo-changes');
	await page.getByRole('button', { name: 'Commit and push' }).click();
	await until('the push', () => debian.as('nopw', 'git -c safe.directory="*" --git-dir=/tmp/hub.git log -1 --format=%s').trim() === 'Raise prices');
	await nav.getByRole('link', { name: 'Branches' }).click();
	await page.getByRole('button', { name: 'New branch' }).click();
	await page.getByRole('dialog').getByLabel('Name').fill('sale');
	await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
	await page.getByRole('button', { name: 'Switch to main' }).click();
	await page.getByRole('button', { name: 'Switch to sale' }).waitFor();
	await nav.getByRole('link', { name: 'Deploy' }).click();
	await page.getByLabel('After pulling, run').fill('echo "deployed as $(id -un)"');
	await page.getByRole('button', { name: 'Deploy now' }).click();
	await page.getByText('deployed as pw').waitFor();
	await sleep(300);
	await shot('repo-deploy');
	assert.equal(await page.evaluate(() => 'pwned' in window), false);
});

test('inputs: dropdown, number, required fields and search, by mouse and keyboard', async () => {
	await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Alerts' }).click();
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const dialog = page.getByRole('dialog');
	const when = dialog.getByRole('combobox', { name: 'When', exact: true });
	const rows = page.getByRole('option');
	await when.click();
	await sleep(300);
	await shot('dropdown');
	await rows.filter({ hasText: 'Load is high' }).click();
	assert.equal(await when.innerText(), 'Load is high');
	assert.equal(await when.getAttribute('aria-expanded'), 'false');
	assert.equal(await dialog.getByLabel('Load per core').inputValue(), '2');

	const marked = () => page.locator('[role=option][data-active]').innerText();
	await when.press('ArrowDown');
	assert.equal(await marked(), 'Load is high');
	await when.press('End');
	assert.equal(await marked(), 'A certificate runs out');
	await when.press('Escape');
	await dialog.waitFor(); // only the list closes
	assert.equal(await when.innerText(), 'Load is high');
	await when.press('m');
	assert.equal(await marked(), 'Memory is high');
	await when.press('Enter');
	assert.equal(await when.innerText(), 'Memory is high');
	await when.press(' ');
	assert.equal(await when.getAttribute('aria-expanded'), 'true');
	await when.click(); // the button closes its own list
	assert.equal(await when.getAttribute('aria-expanded'), 'false');
	await when.click();
	await dialog.getByRole('heading').click(); // and so does a click elsewhere
	assert.equal(await when.getAttribute('aria-expanded'), 'false');

	const minutes = dialog.getByRole('spinbutton', { name: 'For at least this many minutes' });
	const arrows = minutes.locator('xpath=..').locator('button');
	await arrows.first().click();
	await arrows.first().click();
	await arrows.last().click();
	assert.equal(await minutes.inputValue(), '1');
	await minutes.fill('');
	await dialog.getByRole('button', { name: 'Save' }).click();
	await dialog.getByRole('alert').waitFor();
	assert.equal(await minutes.evaluate((el) => el === document.activeElement), true);
	await sleep(300);
	await shot('required');
	await minutes.fill('7');
	assert.equal(await dialog.getByRole('alert').count(), 0);
	await dialog.getByRole('button', { name: 'Save' }).click();
	await page.getByText('Memory is at 95% or more').last().waitFor();
	await dialog.waitFor({ state: 'detached' });

	// a dropdown at the bottom of a small window opens upwards and stays inside
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await page.setViewportSize({ width: 380, height: 420 });
	await sleep(200); // a resize closes the list
	await when.click();
	await sleep(300);
	const box = (await page.getByRole('listbox').boundingBox())!;
	assert.ok(box.y >= 0 && box.x >= 0 && box.y + box.height <= 420 && box.x + box.width <= 380, JSON.stringify(box));
	await page.setViewportSize({ width: 1280, height: 800 });
	await dialog.getByRole('button', { name: 'Cancel' }).click();

	await page.goto(new URL('/servers/1/services', page.url()).href);
	const search = page.getByLabel('Filter services');
	await search.fill('ssh');
	await page.getByRole('button', { name: 'Clear' }).click();
	assert.equal(await search.inputValue(), '');
	await page.goto(new URL('/sites', page.url()).href);
});

test('sites: create one, break its config, fix it and turn it off', async () => {
	const curl = () => debian.exec("bash -c 'exec 3<>/dev/tcp/127.0.0.1/80; printf \"GET / HTTP/1.0\\r\\nHost: shop.localhost\\r\\n\\r\\n\" >&3; cat <&3'");
	await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Sites' }).click();
	await page.getByRole('button', { name: 'Install a web server' }).click();
	await page.getByRole('dialog').getByRole('radio', { name: /^nginx/ }).click();
	await sleep(300);
	await shot('site-install');
	await page.getByRole('dialog').getByRole('button', { name: 'Install', exact: true }).click();
	await page.getByRole('button', { name: 'New site' }).waitFor({ timeout: 120_000 });
	await page.getByText('Done', { exact: true }).waitFor();
	await shot('site-installed');
	await page.getByRole('button', { name: 'New site' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Domains').fill('shop.localhost www.shop.example');
	await dialog.getByRole('button', { name: 'A folder' }).click();
	await dialog.getByLabel('Folder', { exact: true }).fill('/srv/shop');
	await sleep(300);
	await shot('site-new');
	await dialog.getByRole('button', { name: 'Create' }).click();
	await page.getByRole('link', { name: 'shop.localhost', exact: true }).waitFor();
	await sleep(300);
	await shot('sites');
	debian.exec('echo "Welcome to the shop" > /srv/shop/index.html');
	assert.match(curl(), /Welcome to the shop/);
	const [opened] = await Promise.all([page.context().waitForEvent('page'), page.getByRole('link', { name: 'Open shop.localhost' }).click()]);
	await opened.getByText('Welcome to the shop').waitFor();
	assert.match(opened.url(), /^http:\/\/shop\.localhost:\d+\/$/, 'through a tunnel');
	await opened.close();
	// cookies ignore ports: under the panel's own name, the browser would send the session to the server
	const { hostname } = new URL(page.url());
	debian.exec(`sed 's/server_name .*/server_name ${hostname};/' /etc/nginx/sites-available/shop.localhost > /etc/nginx/conf.d/trap.conf && nginx -t 2>/dev/null && systemctl reload nginx`);
	await page.reload();
	const [trap] = await Promise.all([page.context().waitForEvent('page'), page.getByRole('link', { name: `Open ${hostname}` }).click()]);
	await trap.waitForURL(/^http:\/\/[\w.]+:\d+\/$/);
	assert.notEqual(new URL(trap.url()).hostname, hostname);
	await trap.close();
	debian.exec('rm /etc/nginx/conf.d/trap.conf && systemctl reload nginx');
	await page.reload();
	await page.getByRole('link', { name: 'shop.localhost', exact: true }).click();
	const config = page.getByLabel('Config', { exact: true });
	const good = await config.inputValue();
	await config.fill(good.replace('index index.html;', 'indeks index.html;'));
	await page.getByRole('button', { name: 'Test and save' }).click();
	await page.getByText(/unknown directive "indeks"/).waitFor();
	await sleep(300);
	await shot('site-edit');
	await config.fill(`# mine\n${good}`);
	await page.getByRole('button', { name: 'Test and save' }).click();
	await until('the save', () => debian.exec('head -1 /etc/nginx/sites-available/shop.localhost').trim() === '# mine');
	await page.getByRole('checkbox', { name: 'shop.localhost: on' }).click();
	await until('it to be off', () => !/Welcome to the shop/.test(curl()));
	await page.getByRole('button', { name: 'Close the config' }).click();
	debian.exec('systemctl disable --now nginx');
});

test('GitHub: connect with a code, look at a pull request and merge it', async () => {
	await page.getByRole('link', { name: 'Repos', exact: true }).click();
	await page.getByRole('link', { name: 'GitHub', exact: true }).click();
	const connect = page.getByRole('button', { name: 'Connect GitHub' });
	await connect.waitFor();
	await sleep(300);
	await shot('github-connect');
	await connect.click();
	assert.equal(await page.getByTestId('code').innerText(), 'ABCD-1234');
	await shot('github-code');
	hub.answer = 'granted';
	await page.getByText('Connected as octo').waitFor();
	await shot('github-repos');
	await page.getByRole('link', { name: 'acme/app' }).click();
	await page.getByRole('button', { name: /Add <img src=x/ }).click();
	await page.getByRole('dialog').getByText('What it does').waitFor();
	await sleep(250);
	await shot('github-pull');
	await page.getByRole('dialog').getByRole('button', { name: 'Merge', exact: true }).click();
	await until('the merge', () => hub.called('PUT', '/api/repos/acme/app/pulls/7/merge').length === 1);
	await page.getByRole('button', { name: 'Checks' }).click();
	await page.getByRole('button', { name: 'Rerun failed' }).click();
	await until('the rerun', () => hub.called('POST', '/api/repos/acme/app/actions/runs/52097549407/rerun-failed-jobs').length === 1);
	await page.getByRole('button', { name: 'Issues' }).click();
	await page.getByRole('button', { name: /It breaks/ }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Close issue' }).click();
	await until('the issue to close', () => hub.called('PATCH', '/api/repos/acme/app/issues/3').length === 1);
	await page.getByRole('dialog').waitFor({ state: 'detached' });
	await shot('github-issues');
	assert.equal(await page.evaluate(() => 'pwned' in window), false);
});

test('20 servers update live, one goes away and comes back', async () => {
	const { panel: p } = panel.running;
	const key = p.store.hostKey(1)!;
	for (let i = 2; i <= 20; i++) {
		const id = p.store.add({ name: `node-${i}`, host: '127.0.0.1', port: debian.port, user: 'nopw', jumpId: null, tags: ['node'] }, { kind: 'imported', publicKey: p.store.server(1).publicKey, privateKey: p.store.privateKey(1).key });
		if (i === 2) debian.exec('install -d -o nopw -m 700 ~nopw/.ssh; install -o nopw -m 600 ~pw/.ssh/authorized_keys ~nopw/.ssh/authorized_keys');
		p.store.pin(id, key);
		p.engine.add(id);
		await sleep(500); // one container plays all of them, and 20 package checks at once exceed its memory
	}
	await page.getByRole('link', { name: 'Fleet', exact: true }).click();
	await page.reload();
	const rows = page.locator('tbody tr');
	await until('20 rows with live CPU', async () => (await rows.count()) === 20 && (await page.locator('tbody td:nth-child(2):has-text("%")').count()) === 20, 60_000);
	const first = p.views().map((v) => v.sample!.ts);
	await until('every server to be sampled again', () => p.views().every((v, i) => v.sample!.ts > first[i]!), 12_000);
	await shot('fleet');
	const broken = p.store.server(20);
	p.store.update(20, { ...broken, port: 1 });
	p.engine.get(20).start();
	await page.getByText('Connection refused at 127.0.0.1:1').waitFor();
	await page.getByText('1 offline').waitFor();
	p.store.update(20, { ...broken });
	await page.getByText('20 online').waitFor({ timeout: 30_000 });
});

test('the alerts button lists every alert, and each leads to its cause', async () => {
	const button = page.getByRole('button', { name: /alerts?$/ });
	const menu = page.getByRole('dialog', { name: 'Active alerts' });
	await button.click();
	await menu.waitFor();
	await until('every alert to be listed', async () => (await menu.getByRole('listitem').count()) === panel.running.panel.alerts.active().length);
	await sleep(250);
	await shot('alerts-menu');
	// the total can still move while servers report in, so the page is compared with the panel
	const hidden = () => panel.running.panel.alerts.active().filter((a) => a.dismissed).length;
	const counted = (n: number) =>
		until(`the button to leave out ${n}`, async () => hidden() === n && (await button.innerText()).startsWith(String(panel.running.panel.alerts.active().length - n)));
	await menu.getByRole('button', { name: 'Dismiss web-1 broken.service failed' }).click();
	await counted(1);
	await menu.getByRole('link', { name: '1 dismissed' }).click();
	await page.getByRole('button', { name: 'Restore web-1 broken.service failed' }).click();
	await counted(0);
	await page.getByRole('link', { name: 'Fleet', exact: true }).click();
	await button.click();
	await menu.waitFor();
	await page.keyboard.press('Escape');
	await menu.waitFor({ state: 'hidden' });
	await button.click();
	await menu.getByRole('link', { name: /web-1 broken\.service failed/ }).click();
	await page.waitForURL('**/servers/1/services?unit=broken.service');
	await menu.waitFor({ state: 'hidden' });
	await page.getByRole('heading', { name: 'broken.service' }).waitFor();
	await button.click();
	await menu.getByRole('link', { name: 'Alert rules' }).click();
	await page.waitForURL('**/alerts');
	await page.getByRole('link', { name: 'Fleet', exact: true }).click();
});

test('narrow screens, log out and log in', async () => {
	await page.setViewportSize({ width: 390, height: 780 });
	await shot('narrow');
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scrolling');
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.getByRole('button', { name: 'Log out' }).click();
	await page.getByLabel('Name').fill('owner');
	await page.getByLabel('Password').fill(PASSWORD);
	const { DatabaseSync } = await import('node:sqlite');
	const db = new DatabaseSync(`${panel.dir}/wyvern.db`);
	db.exec('UPDATE users SET totp_step = 0'); // a code works once, and the test is faster than 30 s
	db.close();
	await page.getByLabel('6-digit code').fill(totp(secret.value, Math.floor(Date.now() / 30_000)));
	await shot('login');
	await page.getByRole('button', { name: 'Log in' }).click();
	await page.getByText('20 online').waitFor();
});

test('nothing was logged to the browser console as an error', () => assert.deepEqual(problems, []));

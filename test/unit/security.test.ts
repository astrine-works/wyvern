import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Auth, Limiter, network } from '../../src/server/auth.ts';
import { ConfigError, options } from '../../src/server/config.ts';
import { base32, checkTotp, fromBase32, openVault, totp, Vault } from '../../src/server/crypto.ts';
import { backupTo, openDb, Settings } from '../../src/server/db.ts';
import { clientIp, guard, sameOrigin } from '../../src/server/http/guard.ts';
import { absolutePath, address, containerId, Input, newServer, source, unitName } from '../../src/server/input.ts';
import { parseConfig, resolveConfig } from '../../src/server/sshconfig.ts';
import { generateKey, importKey, Store } from '../../src/server/store.ts';

const dir = mkdtempSync(join(tmpdir(), 'wyvern-unit-'));
after(() => rmSync(dir, { recursive: true }));

test('TOTP matches the RFC 6238 vectors and works once', () => {
	const secret = base32(Buffer.from('12345678901234567890'));
	assert.deepEqual(fromBase32(secret), Buffer.from('12345678901234567890'));
	for (const [time, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']] as const) {
		assert.equal(totp(secret, Math.floor(time / 30)), code);
		const step = checkTotp(secret, code, 0, time * 1000);
		assert.equal(step, Math.floor(time / 30));
		assert.equal(checkTotp(secret, code, step!, time * 1000), null, 'a used code is refused');
	}
});

test('sealed values are bound to their key and label', () => {
	const v = new Vault(Buffer.alloc(32, 1));
	const sealed = v.seal('secret', 'credential:1');
	assert.equal(v.open(sealed, 'credential:1'), 'secret');
	assert.throws(() => v.open(sealed, 'credential:2'));
	assert.throws(() => new Vault(Buffer.alloc(32, 2)).open(sealed, 'credential:1'));
	const bent = Buffer.from(sealed, 'base64');
	bent[bent.length - 1]! ^= 1;
	assert.throws(() => v.open(bent.toString('base64'), 'credential:1'));
});

test('files are private, the audit log is append-only and a wrong master key is noticed', () => {
	const db = openDb(dir);
	const settings = new Settings(db);
	openVault(dir, settings, {});
	assert.equal(statSync(join(dir, 'wyvern.db')).mode & 0o777, 0o600);
	assert.equal(statSync(join(dir, 'master.key')).mode & 0o777, 0o600);
	assert.throws(() => openVault(dir, settings, { WYVERN_MASTER_KEY: 'ab'.repeat(32) }), ConfigError);
	db.exec("INSERT INTO audit (ts, action, detail, ok) VALUES (1, 'a', '', 1)");
	assert.throws(() => db.exec("UPDATE audit SET action = 'b'"), /append-only/);
	assert.throws(() => db.exec('DELETE FROM audit'), /append-only/);
	db.close();
});

test('setup token, login, code reuse and lockout', async () => {
	const at = mkdtempSync(join(dir, 'auth-'));
	const db = openDb(at);
	const settings = new Settings(db);
	const auth = new Auth(db, settings, openVault(at, settings, {}));
	const token = auth.newSetupToken();
	await assert.rejects(auth.beginSetup('9.9.9.9', 'wrong'), /not valid/);
	const { secret } = await auth.beginSetup('1.1.1.1', token);
	const step = Math.floor(Date.now() / 30_000);
	const code = totp(secret, step);
	const input = { token, name: 'owner', password: 'correct horse battery', code };
	const session = await auth.finishSetup('1.1.1.1', 'ua', input);
	assert.equal(auth.session(session)?.user, 'owner');
	assert.equal(auth.session(`${session}x`), null);
	await assert.rejects(auth.finishSetup('1.1.1.1', 'ua', input), /not valid/, 'the token works once');
	await assert.rejects(auth.login('1.1.1.1', 'ua', 'owner', 'correct horse battery', code), /only once/);
	const next = totp(secret, step + 1);
	await assert.rejects(auth.login('1.1.1.1', 'ua', 'owner', 'wrong password!', next));
	assert.ok(auth.session(await auth.login('1.1.1.1', 'ua', 'Owner', 'correct horse battery', next)));
	// guesses are counted before they are checked, so sending them together does not help
	const results = await Promise.allSettled(Array.from({ length: 12 }, () => auth.beginSetup('6.6.6.6', 'x')));
	assert.equal(results.filter((r) => r.status === 'rejected' && /Too many/.test(String(r.reason))).length, 4);
	const reset = auth.reset();
	assert.equal(auth.session(session), null, 'reset logs everyone out');
	assert.ok(auth.needsSetup && reset);
	db.close();
});

test('a master key that lost its mode is made private again, and a backup never replaces a file', () => {
	const at = mkdtempSync(join(dir, 'mode-'));
	const db = openDb(at);
	const settings = new Settings(db);
	openVault(at, settings, {});
	chmodSync(join(at, 'master.key'), 0o644);
	openVault(at, settings, {});
	assert.equal(statSync(join(at, 'master.key')).mode & 0o777, 0o600);
	const copy = join(at, 'copy.db');
	backupTo(db, copy);
	assert.equal(statSync(copy).mode & 0o777, 0o600);
	assert.equal(readFileSync(copy).subarray(0, 15).toString(), 'SQLite format 3');
	writeFileSync(join(at, 'mine'), 'x');
	assert.throws(() => backupTo(db, join(at, 'mine')), /EEXIST/);
	assert.equal(readFileSync(join(at, 'mine'), 'utf8'), 'x');
	db.close();
});

test('one IPv6 network counts as one client, however its address is written', () => {
	const same = (a: string, b: string) => assert.equal(network(a), network(b), `${a} ${b}`);
	const differ = (a: string, b: string) => assert.notEqual(network(a), network(b), `${a} ${b}`);
	same('2001:db8::1', '2001:db8::2');
	same('2001:db8::a:1:2:3', '2001:db8::b:1:2:3');
	same('2001:db8::1', '2001:0DB8:0:0:1:2:3:4');
	same('2001:db8:1:2::1', '2001:db8:1:2:ffff:ffff:ffff:ffff');
	same('::ffff:10.0.0.1', '10.0.0.1');
	same('fe80::1%eth0', 'fe80::2%eth1');
	differ('2001:db8:0:1::1', '2001:db8::1');
	differ('10.0.0.1', '10.0.0.2');
	differ('::ffff:10.0.0.1', '::ffff:10.0.0.2');
});

test('whoever has the password gets few tries at the code, from however many addresses', async () => {
	const at = mkdtempSync(join(dir, 'codes-'));
	const db = openDb(at);
	const settings = new Settings(db);
	const auth = new Auth(db, settings, openVault(at, settings, {}));
	const token = auth.newSetupToken();
	const { secret } = await auth.beginSetup('1.1.1.1', token);
	const step = Math.floor(Date.now() / 30_000);
	const password = 'correct horse battery';
	await auth.finishSetup('1.1.1.1', 'ua', { token, name: 'owner', password, code: totp(secret, step) });
	const attempt = (i: number, pw: string, code: string) => auth.login(`10.0.${i}.1`, 'ua', 'owner', pw, code);
	const guesses = async (from: number, n: number, pw: string) => (await Promise.allSettled(Array.from({ length: n }, (_, i) => attempt(from + i, pw, 'wrong')))).filter((r) => /Too many/.test(String((r as PromiseRejectedResult).reason))).length;
	assert.equal(await guesses(0, 12, 'not the password'), 0, 'a stranger cannot use them up');
	assert.ok(await attempt(50, password, totp(secret, step + 1)));
	assert.equal(await guesses(100, 12, password), 2);
	await assert.rejects(attempt(200, password, totp(secret, step + 2)), /Too many/);
	db.close();
});

test('a new setup link does not show the secret of an old one, and a new password ends every session', async () => {
	const at = mkdtempSync(join(dir, 'link-'));
	const db = openDb(at);
	const settings = new Settings(db);
	const auth = new Auth(db, settings, openVault(at, settings, {}), true);
	const leaked = await auth.beginSetup('6.6.6.6', auth.newSetupToken());
	const token = auth.newSetupToken();
	const answers = { token, name: 'owner', password: 'correct horse battery', code: '' };
	await assert.rejects(auth.finishSetup('1.1.1.1', 'ua', answers), /again/, 'the secret of the old link is not used either');
	assert.notEqual((await auth.beginSetup('1.1.1.1', token)).secret, leaked.secret);
	const mine = await auth.finishSetup('1.1.1.1', 'ua', answers);
	const other = await auth.login('1.1.1.1', 'ua', 'owner', answers.password, '');
	const next = await auth.changePassword('1.1.1.1', 'ua', auth.session(mine)!, 'another long password');
	assert.deepEqual([auth.session(mine), auth.session(other), auth.session(next)?.user], [null, null, 'owner']);
	db.close();
});

test('without codes the password still counts, and codes are back once the option is gone', async () => {
	const at = mkdtempSync(join(dir, 'skip-'));
	const db = openDb(at);
	const settings = new Settings(db);
	const vault = openVault(at, settings, {});
	const testing = new Auth(db, settings, vault, true);
	const token = testing.newSetupToken();
	await testing.beginSetup('1.1.1.1', token);
	const password = 'correct horse battery';
	await testing.finishSetup('1.1.1.1', 'ua', { token, name: 'owner', password, code: '' });
	for (let i = 0; i < 2; i++) assert.ok(testing.session(await testing.login('1.1.1.1', 'ua', 'owner', password, '')));
	await assert.rejects(testing.login('1.1.1.1', 'ua', 'owner', 'wrong password!', ''), /Wrong/);
	await assert.rejects(testing.login('1.1.1.1', 'ua', 'other', password, ''), /Wrong/);
	await assert.rejects(new Auth(db, settings, vault).login('1.1.1.1', 'ua', 'owner', password, ''), /Wrong/);
	db.close();
});

test('the limiter counts per key and forgets on success', () => {
	const l = new Limiter(2);
	l.take('a');
	l.take('a');
	assert.throws(() => l.take('a'));
	l.take('b');
	l.clear('a');
	l.take('a');
});

test('Host and Origin', () => {
	const req = (method: string, headers: Record<string, string>, url = '/api/x') => ({ method, headers, url, socket: { remoteAddress: '127.0.0.1' } }) as unknown as IncomingMessage;
	const local = { host: '127.0.0.1', publicUrl: null, tls: null, trustProxy: false };
	const pass = (r: IncomingMessage, o: Parameters<typeof guard>[1] = local, up = false) => guard(r, o, up);
	pass(req('GET', { host: 'localhost:7340' }));
	pass(req('GET', { host: '[::1]:7340' }));
	pass(req('POST', { host: 'localhost:7340', origin: 'http://localhost:7340' }));
	for (const host of ['evil.test', 'localhost.evil.test:7340', '127.0.0.1.evil.test', '192.168.1.2:7340', '']) assert.throws(() => pass(req('GET', { host })), host);
	assert.throws(() => pass(req('POST', { host: 'localhost:7340' })), 'a write without Origin');
	assert.throws(() => pass(req('POST', { host: 'localhost:7340', origin: 'http://localhost:3000' })), 'another local port');
	assert.throws(() => pass(req('POST', { host: 'localhost:7340', origin: 'null' })));
	pass(req('GET', { host: 'wyvern.localhost:7340' }));
	for (const site of ['cross-site', 'same-site']) assert.throws(() => sameOrigin(req('GET', { host: 'localhost:7340', 'sec-fetch-site': site })), site);
	assert.throws(() => pass(req('GET', { host: 'localhost:7340', origin: 'http://localhost:7340', 'sec-fetch-site': 'same-site' }), local, true));
	assert.throws(() => pass(req('GET', { host: 'localhost:7340' }), local, true), 'a WebSocket without Origin');
	assert.throws(() => pass(req('GET', { host: 'localhost:7340', origin: 'https://evil.test' }), local, true));
	const proxied = { host: '127.0.0.1', publicUrl: new URL('https://panel.example.com'), tls: null, trustProxy: true };
	pass(req('POST', { host: 'panel.example.com', origin: 'https://panel.example.com' }), proxied);
	assert.throws(() => pass(req('POST', { host: 'panel.example.com', origin: 'http://panel.example.com' }), proxied));
	assert.throws(() => pass(req('GET', { host: 'localhost:7340' }), proxied));
	const spoofed = req('GET', { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' });
	assert.equal(clientIp(spoofed, true), '5.6.7.8');
	assert.equal(clientIp(spoofed, false), '127.0.0.1');
});

test('a public address needs encryption and a public URL', () => {
	const env = { WYVERN_DATA_DIR: dir };
	assert.equal(options({}, env).host, '127.0.0.1');
	assert.throws(() => options({ host: '0.0.0.0' }, env), /Refusing/);
	assert.throws(() => options({ host: '0.0.0.0', 'trust-proxy': true }, env), /public-url/);
	assert.throws(() => options({ 'public-url': 'http://panel.example.com' }, env), /https/);
	assert.throws(() => options({ 'tls-cert': 'x' }, env), /together/);
	assert.equal(options({ host: '0.0.0.0', 'trust-proxy': true, 'public-url': 'https://p.example' }, env).publicUrl!.host, 'p.example');
	assert.throws(() => options({ port: '80x' }, env));
	const skip = { 'insecure-skip-code': true };
	assert.equal(options({}, env).skipCode, false);
	assert.equal(options(skip, env).skipCode, true);
	assert.throws(() => options({ ...skip, 'public-url': 'https://p.example' }, env), /testing/);
	assert.throws(() => options({ ...skip, 'trust-proxy': true, 'public-url': 'https://p.example' }, env), /testing/);
	assert.throws(() => options({ ...skip, host: '0.0.0.0', 'trust-proxy': true, 'public-url': 'https://p.example' }, env), /testing/);
});

test('input that names things on a server', () => {
	assert.equal(absolutePath('/a/../../etc//passwd/.'), '/etc/passwd');
	for (const p of [undefined, '', 'etc', '/a\0b']) assert.throws(() => absolutePath(p));
	assert.equal(unitName('getty@tty1.service'), 'getty@tty1.service');
	for (const u of ['-rf.service', 'a b.service', 'nginx', '$(id).service', 'a/b.service']) assert.throws(() => unitName(u), u);
	assert.throws(() => containerId('--all'));
	for (const h of ['-oProxyCommand=x', 'a b', 'a/b', '', 'x'.repeat(300)]) assert.throws(() => address(h), h);
	for (const h of ['web-1.example.com', '10.0.0.1', '::1', 'fe80::1%eth0']) assert.equal(address(h), h);
	assert.equal(source('10.0.0.0/8'), '10.0.0.0/8');
	for (const s of ['10.0.0.0/33', 'any; id', '10.0.0.1/8/8']) assert.throws(() => source(s), s);
	const base = { name: 'a', host: 'h', port: 22, user: 'u', tags: [] };
	assert.throws(() => newServer(new Input({ ...base, user: '-l' })));
	assert.throws(() => newServer(new Input({ ...base, name: 'a\u202eb' })), 'direction overrides can disguise a name');
	assert.throws(() => newServer(new Input({ ...base, port: 0 })));
});

test('keys: generate, import, passphrase and jump loops', () => {
	const k = generateKey();
	assert.match(k.publicKey, /^ssh-ed25519 [A-Za-z0-9+/=]+ wyvern$/);
	assert.equal(importKey(k.privateKey).publicKey, k.publicKey);
	assert.throws(() => importKey(k.publicKey), /public key/);
	assert.throws(() => importKey('nonsense'));
	const at = mkdtempSync(join(dir, 'store-'));
	const db = openDb(at);
	const store = new Store(db, openVault(at, new Settings(db), {}));
	const s = (name: string, jumpId: number | null) => ({ name, host: 'h', port: 22, user: 'u', jumpId, tags: [] });
	const a = store.add(s('a', null), k);
	const b = store.add(s('b', a), k);
	assert.throws(() => store.update(a, s('a', b)), /loop/);
	assert.throws(() => store.add(s('A', null), k), /already/);
	assert.throws(() => store.remove(a), /connects through/);
	assert.equal(store.privateKey(b).key, k.privateKey);
	assert.ok(!JSON.stringify(db.prepare('SELECT * FROM credentials').all()).includes('OPENSSH'), 'private keys are never stored in the clear');
	db.close();
});

test('~/.ssh/config: first value wins, wildcards, negation, include', () => {
	const main = `Host web
  HostName 10.0.0.5
  User deploy
Host jump
  Port=2222
Include extra
Host *.lab !old.lab
  User lab
Host *
  User fallback
  IdentityFile ~/.ssh/id_%r
Match host secret
  User nobody
`;
	const hosts = resolveConfig(parseConfig(main, () => ['Host new.lab old.lab\n  ProxyJump jump\n']), '/home/me');
	const get = (alias: string) => hosts.find((h) => h.alias === alias)!;
	assert.deepEqual(hosts.map((h) => h.alias), ['web', 'jump', 'new.lab', 'old.lab']);
	assert.deepEqual(get('web'), { alias: 'web', host: '10.0.0.5', port: 22, user: 'deploy', identityFile: '/home/me/.ssh/id_deploy', proxyJump: null });
	assert.equal(get('jump').port, 2222);
	assert.equal(get('new.lab').user, 'lab');
	assert.equal(get('new.lab').proxyJump, 'jump');
	assert.equal(get('old.lab').user, 'fallback');
});

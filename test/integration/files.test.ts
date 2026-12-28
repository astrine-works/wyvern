import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import type { AuditEntry, FileContent, Listing } from '../../src/shared/api.ts';
import { ApiFailure, sleep, Target, TestPanel, until } from '../harness.ts';

const panel = new TestPanel();
let debian: Target;
let alpine: Target;
let id = 0;
let small = 0;
before(async () => {
	await panel.start();
	await panel.setup();
	debian = new Target('debian');
	alpine = new Target('alpine');
	await Promise.all([debian.booted(), alpine.booted()]);
	id = await panel.addServer(debian, 'nopw');
	small = await panel.addServer(alpine, 'root');
});
after(async () => {
	await panel.close();
	debian?.stop();
	alpine?.stop();
});
const refused = (code: string) => (e: unknown) => e instanceof ApiFailure && e.code === code;
const q = encodeURIComponent;
const list = (path: string, sudo = false, server = id) => panel.get<Listing>(`/servers/${server}/files?path=${q(path)}${sudo ? '&sudo=1' : ''}`);
const read = (path: string, sudo = false, server = id) => panel.get<FileContent>(`/servers/${server}/file?path=${q(path)}${sudo ? '&sudo=1' : ''}`);
const write = (path: string, content: string, hash: string | null, sudo = false, server = id) => panel.put<{ hash: string }>(`/servers/${server}/file`, { path, content, hash, sudo });

/** Streams without holding the file in memory, like a browser does. */
function upload(path: string, size: number, chunk: Buffer, opts: { sudo?: boolean; overwrite?: boolean; stopAfter?: number } = {}): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = request(`${panel.url}/api/servers/${id}/upload?path=${q(path)}${opts.sudo ? '&sudo=1' : ''}${opts.overwrite ? '&overwrite=1' : ''}`, {
			method: 'PUT',
			headers: { origin: panel.url, cookie: panel.cookie, 'content-length': size },
		});
		req.on('response', (res) => (res.resume(), resolve(res.statusCode!)));
		req.on('error', reject);
		let sent = 0;
		const more = () => {
			while (sent < size) {
				if (opts.stopAfter !== undefined && sent >= opts.stopAfter) return void req.destroy(new Error('stopped'));
				const part = chunk.subarray(0, Math.min(chunk.length, size - sent));
				sent += part.length;
				if (!req.write(part)) return void req.once('drain', more);
			}
			req.end();
		};
		more();
	});
}

test('root and user listings agree, including hostile names', async () => {
	for (const [server, target] of [[id, debian], [small, alpine]] as const) {
		target.exec(`mkdir -p /srv/l && cd /srv/l && chmod 755 . && touch -- 'a b' "$(printf 'new\\nline')" '-rf' ./- '<img src=x onerror=alert(1)>' .hidden 'ünï' && mkdir dir && ln -s dir to-dir && ln -s gone broken && printf 12345 > five && chmod 4750 five`);
		const user = await list('/srv/l', false, server);
		const names = user.entries.map((e) => e.name).sort();
		assert.deepEqual(names, ['a b', 'new\nline', '-rf', '-', '<img src=x onerror=alert(1)>', '.hidden', 'ünï', 'dir', 'to-dir', 'broken', 'five'].sort());
		const get = (n: string) => user.entries.find((e) => e.name === n)!;
		assert.deepEqual([get('dir').kind, get('to-dir').target, get('broken').target, get('five').size, get('five').mode.toString(8), get('five').owner], ['dir', 'dir', null, 5, '4750', 'root']);
		if (server === id) assert.deepEqual(await list('/srv/l', true, server), user);
	}
	await assert.rejects(list('/root'), refused('forbidden'));
	await assert.rejects(list('/nope'), refused('not-found'));
	await assert.rejects(list('/nope', true), refused('not-found'));
	assert.ok((await list('/root', true)).entries.length > 0);
});

test('editing a root file keeps owner, mode and links, and notices other edits', async () => {
	debian.exec('echo one > /etc/demo.conf; chown root:pw /etc/demo.conf; chmod 640 /etc/demo.conf; ln -f /etc/demo.conf /etc/demo.hard; ln -sf /etc/demo.conf /srv/soft.conf');
	await assert.rejects(read('/etc/demo.conf'), refused('forbidden'));
	const f = await read('/etc/demo.conf', true);
	assert.deepEqual([f.content, f.owner, f.mode.toString(8)], ['one\n', 'root', '640']);
	const inode = debian.exec('stat -c "%i %U:%G %a" /etc/demo.conf');
	const next = await write('/srv/soft.conf', 'two\r\nünï "$(id)" \\ \'\n', f.hash, true);
	assert.equal(debian.exec('cat /etc/demo.hard'), 'two\r\nünï "$(id)" \\ \'\n');
	assert.equal(debian.exec('stat -c "%i %U:%G %a" /etc/demo.conf'), inode);
	assert.ok(debian.exec('readlink /srv/soft.conf').includes('demo.conf'));
	debian.exec('echo other >> /etc/demo.conf');
	await assert.rejects(write('/etc/demo.conf', 'three', next.hash, true), refused('conflict'));
	assert.match(debian.exec('cat /etc/demo.conf'), /other/);
	await assert.rejects(write('/etc/demo.conf', 'new', null, true), refused('conflict'), 'a new file never replaces one');
	await assert.rejects(write('/etc/nope/x', 'new', null, true), refused('not-found'));
});

test('what the editor refuses, and what it can create', async () => {
	debian.exec("head -c 3000000 /dev/zero | tr '\\0' a > /tmp/big; printf 'a\\0b' > /tmp/bin; printf 'caf\\351' > /tmp/latin; printf '\\357\\273\\277bom' > /tmp/bom; : > /tmp/empty; chmod a+r /tmp/*");
	for (const p of ['/tmp/big', '/tmp/bin', '/tmp/latin']) await assert.rejects(read(p), refused('unsupported'), p);
	const bom = await read('/tmp/bom');
	await write('/tmp/bom2', bom.content, null);
	assert.equal(debian.exec('cmp /tmp/bom /tmp/bom2 && echo same').trim(), 'same');
	assert.equal((await read('/tmp/empty')).content, '');
	const made = await write('/home/nopw/new.txt', 'x', null);
	assert.equal(debian.exec('stat -c "%U %a" /home/nopw/new.txt').trim(), 'nopw 664');
	await write('/home/nopw/new.txt', '', made.hash);
	assert.equal(debian.exec('stat -c %s /home/nopw/new.txt').trim(), '0');
	const f = await read('/etc/hostname', false, small);
	await write('/etc/hostname', 'changed\n', f.hash, false, small);
	assert.equal(alpine.exec('cat /etc/hostname'), 'changed\n');
});

test('a 400 MB transfer streams both ways without filling memory', async () => {
	const chunk = randomBytes(1 << 20);
	const size = 400 << 20;
	const hash = createHash('sha256');
	for (let i = 0; i < 400; i++) hash.update(chunk);
	const want = hash.digest('hex');
	global.gc?.();
	const start = process.memoryUsage().rss;
	let peak = 0;
	const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50).unref();
	assert.equal(await upload('/home/nopw/large.bin', size, chunk), 200);
	assert.equal(debian.exec('sha256sum /home/nopw/large.bin').split(' ')[0], want);
	const res = await panel.fetch('GET', `/api/servers/${id}/download?path=/home/nopw/large.bin`);
	assert.equal(res.headers.get('content-length'), String(size));
	assert.equal(res.headers.get('content-type'), 'application/octet-stream');
	const got = createHash('sha256');
	for await (const part of res.body!) got.update(part);
	assert.equal(got.digest('hex'), want);
	clearInterval(timer);
	assert.ok(peak - start < 250e6, `memory grew by ${Math.round((peak - start) / 1e6)} MB`);
});

test('an interrupted upload changes nothing', async () => {
	const chunk = randomBytes(1 << 20);
	debian.exec('echo keep > /srv/keep.bin; chmod 600 /srv/keep.bin');
	await assert.rejects(upload('/srv/keep.bin', 50 << 20, chunk, { sudo: true, overwrite: true, stopAfter: 5 << 20 }));
	await assert.rejects(upload('/srv/fresh.bin', 50 << 20, chunk, { sudo: true, stopAfter: 5 << 20 }));
	await until('the temporary files to go', () => !debian.exec('ls -A /srv').includes('.wyvern-'));
	await sleep(300);
	assert.equal(debian.exec('cat /srv/keep.bin'), 'keep\n');
	assert.ok(!debian.exec('ls /srv').includes('fresh.bin'));
	assert.equal(await upload('/srv/keep.bin', 10, chunk, { sudo: true }), 409, 'replacing has to be asked for');
	assert.equal(await upload('/srv/keep.bin', 10, chunk, { sudo: true, overwrite: true }), 200);
	assert.equal(debian.exec('stat -c "%s %U %a" /srv/keep.bin').trim(), '10 root 600');
	assert.equal(await upload('/root/x', 10, chunk), 403);
	assert.equal(await upload('/home/nopw/zero', 0, chunk), 200);
	assert.equal(debian.exec('stat -c "%s %a" /home/nopw/zero').trim(), '0 664');
});

test('a refused large upload is answered, and abandoned streams give their sessions back', async () => {
	const chunk = randomBytes(1 << 20);
	assert.equal(await upload('/root/x', 20 << 20, chunk), 403);
	assert.equal(await upload('/srv/keep.bin', 20 << 20, chunk, { sudo: true }), 409);
	// far more than one server's connections could hold if any of them leaked
	for (let round = 0; round < 6; round++) {
		await Promise.all(
			Array.from({ length: 10 }, async () => {
				const stop = new AbortController();
				const res = await fetch(`${panel.url}/api/servers/${id}/download?path=/home/nopw/large.bin`, { headers: { cookie: panel.cookie }, signal: stop.signal });
				await res.body!.getReader().read();
				stop.abort();
			}),
		);
	}
	for (let i = 0; i < 60; i += 10) {
		const open = Array.from({ length: 10 }, () => panel.stream(`/ws/servers/${id}/terminal`));
		await Promise.all(open.map((t) => new Promise((resolve) => t.ws.once('open', resolve))));
		open.forEach((t) => t.ws.close()); // before the shell is there
	}
	assert.equal((await list('/srv')).path, '/srv');
	await until('the remote commands to end', () => !/head -c|-bash/.test(debian.exec('ps -u nopw -o args= || true')));
});

test('as root, a folder or file that is really a link is not followed', async () => {
	debian.exec('mkdir -p /srv/victim /srv/user && echo safe > /srv/victim/f && chmod 600 /srv/victim/f && ln -s /srv/victim /srv/user/dir && ln -s /srv/victim/f /srv/user/f && chown -h nopw: /srv/user /srv/user/*');
	const op = (name: string, body: object) => panel.post(`/servers/${id}/files/${name}`, { sudo: true, ...body });
	await assert.rejects(op('delete', { paths: ['/srv/user/dir/f'] }), refused('conflict'));
	await assert.rejects(op('chmod', { path: '/srv/user/f', mode: 0o777 }), refused('conflict'));
	await assert.rejects(op('chmod', { path: '/srv/user/dir/f', mode: 0o777 }), refused('conflict'));
	await assert.rejects(op('rename', { from: '/srv/user/dir/f', to: '/srv/user/g' }), refused('conflict'));
	await assert.rejects(write('/srv/user/dir/new', 'x', null, true), refused('conflict'));
	assert.equal(await upload('/srv/user/f', 3, Buffer.from('bad'), { sudo: true, overwrite: true }), 409);
	assert.equal(debian.exec('cat /srv/victim/f; ls /srv/victim; stat -c %a /srv/victim/f'), 'safe\nf\n600\n');
	assert.equal((await list('/srv/user/dir', true)).path, '/srv/victim', 'the listing leads to the real place');
	await op('chmod', { path: '/srv/victim/f', mode: 0o640 });
	await op('delete', { paths: ['/srv/user/dir'] });
	assert.equal(debian.exec('stat -c %a /srv/victim/f').trim(), '640', 'deleting a link leaves its target');
});

test('the same holds for an account that is root, and for saving a file', async () => {
	alpine.exec('mkdir -p /srv/victim /srv/user && echo safe > /srv/victim/f && ln -s /srv/victim /srv/user/dir && ln -s /srv/victim/f /srv/user/f && chown -h plain: /srv/user /srv/user/*');
	const op = (name: string, body: object) => panel.post(`/servers/${small}/files/${name}`, body);
	assert.equal((await list('/srv/user/dir', false, small)).path, '/srv/victim');
	await assert.rejects(op('delete', { paths: ['/srv/user/dir/f'] }), refused('conflict'));
	await assert.rejects(op('chmod', { path: '/srv/user/f', mode: 0o777 }), refused('conflict'));
	await assert.rejects(write('/srv/user/dir/new', 'x', null, false, small), refused('conflict'));
	const f = await read('/srv/user/f', false, small);
	await assert.rejects(write('/srv/user/f', 'bad', f.hash, false, small), refused('conflict'));
	assert.equal(alpine.exec('cat /srv/victim/f; ls /srv/victim'), 'safe\nf\n');
	await write('/srv/victim/f', 'edited\n', f.hash, false, small);
	assert.equal(alpine.exec('cat /srv/victim/f'), 'edited\n');

	const same = await read('/srv/user/f', true);
	await assert.rejects(write('/srv/user/f', 'bad', same.hash, true), refused('conflict'));
	assert.equal(debian.exec('cat /srv/victim/f'), 'safe\n');
	const log = await panel.get<AuditEntry[]>(`/audit?server=${id}`);
	assert.ok(log.some((e) => e.action === 'file.read' && e.detail === '/srv/user/f' && e.ok), 'reading as root is on record');
});

test('downloads are attachments whatever the name, folders come as an archive', async () => {
	const name = `we"ird\r\n'é.html`;
	debian.exec(`printf '<script>1</script>' > "/tmp/$(printf 'we"ird\\r\\n'"'"'é.html')"; chmod 644 /tmp/*.html`);
	const res = await panel.fetch('GET', `/api/servers/${id}/download?path=${q(`/tmp/${name}`)}`);
	assert.equal(res.status, 200);
	assert.equal(res.headers.get('content-disposition'), "attachment; filename*=UTF-8''we%22ird%0D%0A%27%C3%A9.html");
	assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
	assert.equal(await res.text(), '<script>1</script>');
	const partial = await panel.fetch('GET', `/api/servers/${id}/download?path=/srv/l`);
	await assert.rejects(partial.arrayBuffer(), 'an archive that misses an unreadable file does not look finished');
	const tar = await panel.fetch('GET', `/api/servers/${id}/download?path=/srv/l&sudo=1`);
	const data = Buffer.from(await tar.arrayBuffer());
	assert.match(tar.headers.get('content-disposition')!, /l\.tar\.gz$/);
	assert.deepEqual([data[0], data[1]], [0x1f, 0x8b]);
	assert.equal((await panel.fetch('GET', `/api/servers/${id}/download?path=/etc/shadow`)).status, 403);
	assert.match(await (await panel.fetch('GET', `/api/servers/${id}/download?path=/proc/uptime`)).text(), /^\d+\.\d+ /);
});

test('folders, rename, mode and delete', async () => {
	const op = (name: string, body: object) => panel.post(`/servers/${id}/files/${name}`, { sudo: false, ...body });
	await op('mkdir', { path: '/home/nopw/-d' });
	await assert.rejects(op('mkdir', { path: '/home/nopw/-d' }), refused('conflict'));
	await write('/home/nopw/-d/-f', 'x', null);
	await op('chmod', { path: '/home/nopw/-d/-f', mode: 0o600 });
	assert.equal(debian.exec('stat -c %a /home/nopw/-d/-f').trim(), '600');
	await op('rename', { from: '/home/nopw/-d/-f', to: '/home/nopw/-d/*' });
	await write('/home/nopw/-d/other', 'x', null);
	await assert.rejects(op('rename', { from: '/home/nopw/-d/other', to: '/home/nopw/-d/*' }), refused('conflict'));
	await op('delete', { paths: ['/home/nopw/-d/*'] });
	assert.equal(debian.exec('ls /home/nopw/-d').trim(), 'other', 'a star is a name, not a pattern');
	await op('delete', { paths: ['/home/nopw/-d'] });
	for (const p of ['/', '/etc', '/home/../etc/']) await assert.rejects(op('delete', { paths: [p], sudo: true }), refused('forbidden'), p);
});

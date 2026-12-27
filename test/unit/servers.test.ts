import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { inKnownHosts } from '../../src/server/sshconfig.ts';
import { Slots } from '../../src/shared/each.ts';
import { parseServerList } from '../../src/web/lib/serverList.ts';

const read = (text: string) => parseServerList(text).servers.map((s) => `${s.name} ${s.user ?? '-'} ${s.host} ${s.port} ${s.tags.join(',')}`.trim());

test('server lists: the shapes people have', () => {
	assert.deepEqual(read('10.0.0.1\nroot@10.0.0.2:2222\ndb.example.com'), ['10.0.0.1 - 10.0.0.1 22', '10.0.0.2 root 10.0.0.2 2222', 'db.example.com - db.example.com 22']);
	assert.deepEqual(read('web-1 10.0.0.1 #Web #eu\n10.0.0.2 web-2\nweb-3 web3.example.com'), ['web-1 - 10.0.0.1 22 web,eu', 'web-2 - 10.0.0.2 22', 'web-3 - web3.example.com 22']);
	assert.deepEqual(read('name,host,port,user\nweb-1,10.0.0.1,2201,root\nweb-2;10.0.0.2;22;ops'), ['web-1 root 10.0.0.1 2201', 'web-2 ops 10.0.0.2 22']);
	assert.deepEqual(read('ssh root@10.0.0.1 -p 2222\nssh -p 23 ops@host-b'), ['10.0.0.1 root 10.0.0.1 2222', 'host-b ops host-b 23']);
	assert.deepEqual(read('[2001:db8::1]:2222\nv6 root@2001:db8::2'), ['2001:db8::1 - 2001:db8::1 2222', 'v6 root 2001:db8::2 22']);
	assert.deepEqual(
		read('# mine\n[web_servers]\nweb1 ansible_host=10.0.0.1 ansible_user=root ansible_port=2222 http_port=80\nweb2.example.com\n[all:vars]\nansible_user=ops\n[all]\nlast'),
		['web1 root 10.0.0.1 2222 web_servers', 'web2.example.com - web2.example.com 22 web_servers', 'last - last 22'],
	);
	const bad = parseServerList('ok\nroot@\nx 10.0.0.1:99999');
	assert.deepEqual([bad.servers.length, bad.problems], [1, ['Line 2: root@', 'Line 3: x 10.0.0.1:99999']]);
});

test('known_hosts: names, ports, hashes, and nothing that is revoked', () => {
	const hashed = (name: string) => `|1|${Buffer.from('salt').toString('base64')}|${createHmac('sha1', 'salt').update(name).digest('base64')}`;
	const file = ['web,10.0.0.1 ssh-ed25519 AAAA comment', '[db]:2222 ssh-ed25519 BBBB', `${hashed('[secret]:23')} ssh-ed25519 CCCC`, '@revoked bad ssh-ed25519 DDDD', ''].join('\n');
	const known = (host: string, port: number, key: string) => inKnownHosts(file, host, port, key);
	assert.deepEqual([known('10.0.0.1', 22, 'AAAA'), known('WEB', 22, 'AAAA'), known('db', 2222, 'BBBB'), known('secret', 23, 'CCCC')], [true, true, true, true]);
	assert.deepEqual([known('web', 22, 'BBBB'), known('web', 2222, 'AAAA'), known('db', 22, 'BBBB'), known('secret', 22, 'CCCC'), known('bad', 22, 'DDDD')], [false, false, false, false, false]);
});

test('slots: never more than allowed, and a failure frees its place', async () => {
	const slots = new Slots(2);
	let now = 0;
	let most = 0;
	const results = await Promise.allSettled(
		Array.from({ length: 7 }, (_, i) =>
			slots.use(async () => {
				most = Math.max(most, ++now);
				await new Promise((r) => setTimeout(r, 2));
				now--;
				if (i % 2) throw new Error('no');
				return i;
			}),
		),
	);
	assert.deepEqual([most, now, results.filter((r) => r.status === 'fulfilled').length], [2, 0, 4]);
});

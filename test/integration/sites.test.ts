import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Run, SiteFile, WebInstall, WebKind, WebServer } from '../../src/shared/api.ts';
import { ApiFailure, Target, TestPanel, until } from '../harness.ts';

const panel = new TestPanel();
let web: Target;
let nopw = 0;
let pw = 0;
const refused = (code: string) => (e: unknown) => e instanceof ApiFailure && e.code === code;
const list = () => panel.get<WebServer[]>(`/servers/${nopw}/sites`);
const server = async (id: WebKind) => (await list()).find((w) => w.id === id)!;
const post = (path: string, body: object) => panel.post(`/servers/${nopw}/sites${path}`, body);
const create = (id: WebKind, names: string, type: string, target: string) => post('', { server: id, names, type, target });
const read = (id: WebKind, file: string) => panel.get<SiteFile>(`/servers/${nopw}/sites/file?server=${id}&file=${encodeURIComponent(file)}`);
const curl = (host: string, port = 80) => web.exec(`curl -s -m 5 -o /tmp/body -w '%{http_code}' -H 'Host: ${host}' http://127.0.0.1:${port}/ || true; echo; cat /tmp/body`).trim();
const files = (dir: string) => web.exec(`ls -A ${dir}`).trim().split('\n').filter(Boolean);

before(async () => {
	await panel.start();
	await panel.setup();
	web = new Target('web', 'web', ['--cap-add=SYS_PTRACE']); // root on a real server may read the environment of a service
	await web.booted();
	nopw = await panel.addServer(web, 'nopw');
	pw = await panel.addServer(web, 'pw');
	web.exec('mkdir -p /srv/app && echo "the app" > /srv/app/index.html && busybox httpd -p 127.0.0.1:9000 -h /srv/app; systemctl start nginx caddy apache2 openresty');
});
after(async () => {
	await panel.close();
	web?.stop();
});

test('installing: Debian, with a second server for the same port, and Alpine', async () => {
	const install = async (id: number, body: object) => {
		const run = await panel.post<Run>(`/servers/${id}/sites/install`, body);
		return until('the install', async () => {
			const r = await panel.get<Run>(`/runs/${run.id}`);
			return r.finished ? r.targets[0]! : null;
		}, 150_000);
	};
	const options = (id: number) => panel.get<WebInstall>(`/servers/${id}/sites/install`);
	const debian = new Target('debian', 'bare', ['--cap-add=SYS_PTRACE']); // to see whose port it is, as root can on a real server
	const alpine = new Target('alpine');
	try {
		await debian.booted();
		const id = await panel.addServer(debian, 'pw');
		const fresh = await options(id);
		assert.deepEqual([fresh.offers.map((o) => o.installed), fresh.taken, fresh.firewall], [[false, false, false], [], true]);
		await assert.rejects(panel.post(`/servers/${id}/sites/install`, { server: 'openresty' }), refused('bad-request'));
		await assert.rejects(panel.post(`/servers/${id}/sites/install`, { server: 'caddy' }), refused('sudo-required'));
		await panel.post(`/servers/${id}/sudo`, { password: 'sudo-secret' });
		const caddy = await install(id, { server: 'caddy', firewall: true });
		assert.deepEqual([caddy.status, /Caddy is running and starts at every boot\.\s*$/.test(caddy.output)], ['done', true], caddy.output);
		assert.match(debian.exec('cat /etc/ufw/user.rules'), /--dport 80 -j ACCEPT[\s\S]*--dport 443 -j ACCEPT/);
		assert.equal(debian.exec('systemctl is-enabled caddy; systemctl is-active caddy'), 'enabled\nactive\n');
		const [found] = await panel.get<WebServer[]>(`/servers/${id}/sites`);
		assert.deepEqual([found!.id, found!.running, found!.canCreate], ['caddy', true, true], 'ready for the first site');

		const now = await options(id);
		assert.deepEqual([now.offers.find((o) => o.id === 'caddy')!.installed, now.taken], [true, [{ port: 80, process: 'caddy' }]]);
		await assert.rejects(panel.post(`/servers/${id}/sites/install`, { server: 'caddy' }), refused('conflict'));
		const apache = await install(id, { server: 'apache' });
		assert.deepEqual([apache.status, /installed but did not start/.test(apache.output)], ['failed', true], apache.output);
		assert.equal(debian.exec('systemctl is-active caddy').trim(), 'active');
		assert.equal(debian.exec('ls -d /var/tmp/wyvern-job.* 2>/dev/null || echo none').trim(), 'none');

		await alpine.booted();
		const small = await panel.addServer(alpine, 'root');
		const nginx = await install(small, { server: 'nginx' });
		assert.deepEqual([nginx.status, /start it yourself/.test(nginx.output)], ['done', true], nginx.output);
		const [there] = await panel.get<WebServer[]>(`/servers/${small}/sites`);
		assert.deepEqual([there!.id, there!.running, there!.canCreate], ['nginx', false, true]);
	} finally {
		debian.stop();
		alpine.stop();
	}
});

test('all four are found with their sites', async () => {
	const all = await list();
	assert.deepEqual(all.map((w) => [w.id, w.running, w.canCreate]), [['nginx', true, true], ['openresty', true, false], ['caddy', true, false], ['apache', true, true]]);
	for (const w of all) assert.match(w.version, /^\d+\.\d+/, w.id);
	const of = (id: WebKind) => all.find((w) => w.id === id)!.sites.map((s) => [s.name, s.enabled, s.canToggle, s.main]);
	assert.deepEqual(of('nginx'), [['default', true, true, false]]);
	assert.deepEqual(of('openresty'), [['nginx.conf', true, false, true]]);
	assert.deepEqual(of('caddy'), [['Caddyfile', true, false, true]]);
	assert.deepEqual(of('apache').sort(), [['000-default', true, true, false], ['default-ssl', false, true, false]]);
});

test('nginx: add, break, fix, turn off and remove a site', async () => {
	const file = '/etc/nginx/sites-available/app.test';
	await create('nginx', 'app.test www.app.test', 'proxy', '9000');
	assert.equal(curl('www.app.test'), '200\nthe app');
	await assert.rejects(create('nginx', 'other.test app.test', 'proxy', '9000'), refused('conflict'));

	const { content, hash } = await read('nginx', file);
	const save = (text: string, h = hash) => panel.put(`/servers/${nopw}/sites/file`, { server: 'nginx', file, content: text, hash: h });
	await assert.rejects(save(content.replace('proxy_pass', 'proxy_piss')), (e) => refused('conflict')(e) && /nothing was changed[\s\S]*unknown directive "proxy_piss"/.test(String(e)));
	assert.equal((await read('nginx', file)).content, content);
	assert.equal(web.exec('nginx -t 2>&1 | tail -1').includes('successful'), true);
	await save(content.replace('location / {', 'add_header X-It "is $host\'s";\n\tlocation / {'));
	assert.match(web.exec("curl -si -H 'Host: app.test' http://127.0.0.1/"), /X-It: is app\.test's/);
	await assert.rejects(save(content), refused('conflict'), 'the file changed since it was read');
	assert.deepEqual(web.exec(`stat -c '%U %a' ${file}`).trim(), 'root 644');

	const now = await read('nginx', file);
	await Promise.all([save(`${now.content}# more\n`, now.hash), post('/toggle', { server: 'nginx', file, enabled: false })]);
	assert.match((await read('nginx', file)).content, /# more/, 'changes at the same time wait for each other');
	assert.ok(!files('/etc/nginx/sites-enabled').includes('app.test'));
	assert.notEqual(curl('app.test'), '200\nthe app');
	assert.equal((await server('nginx')).sites.find((s) => s.file === file)!.enabled, false);
	await post('/toggle', { server: 'nginx', file, enabled: true });
	assert.equal(curl('app.test'), '200\nthe app');
	await post('/remove', { server: 'nginx', file });
	assert.deepEqual([files('/etc/nginx/sites-available'), files('/etc/nginx/sites-enabled')], [['default'], ['default']]);
	assert.deepEqual(files('/tmp').filter((f) => f.startsWith('tmp.')), [], 'nothing is left behind');
});

test('nginx: a folder site, a folder of plain files, and a change that breaks something else', async () => {
	await create('nginx', 'files.test', 'folder', '/srv/files');
	assert.equal(web.exec('stat -c %U /srv/files').trim(), 'nopw');
	web.as('nopw', 'echo hello > /srv/files/index.html');
	assert.equal(curl('files.test'), '200\nhello');
	web.exec(`printf 'server { listen 80; server_name plain.test; return 200 plain; }' > /etc/nginx/conf.d/plain.conf; printf 'gzip_vary on;' > /etc/nginx/conf.d/tune.conf; nginx -s reload`);
	const plain = () => server('nginx').then((w) => w.sites.find((s) => s.names[0] === 'plain.test')!);
	assert.ok(!(await server('nginx')).sites.some((s) => s.name === 'tune'), 'a file without a site is not one');
	await post('/toggle', { server: 'nginx', file: (await plain()).file, enabled: false });
	assert.deepEqual([(await plain()).file, (await plain()).enabled, (await plain()).name], ['/etc/nginx/conf.d/plain.conf.disabled', false, 'plain']);
	await post('/toggle', { server: 'nginx', file: (await plain()).file, enabled: true });
	assert.equal(curl('plain.test'), '200\nplain');

	// another file needs what this one defines, so removing it has to be undone in full
	web.exec(`printf 'upstream shared { server 127.0.0.1:9000; }\nserver { listen 80; server_name a.test; }' > /etc/nginx/sites-available/a; ln -s ../sites-available/a /etc/nginx/sites-enabled/00-a
		printf 'server { listen 80; server_name b.test; location / { proxy_pass http://shared; } }' > /etc/nginx/sites-enabled/b; nginx -t 2>/dev/null && nginx -s reload`);
	for (const path of ['/remove', '/toggle']) await assert.rejects(post(path, { server: 'nginx', file: '/etc/nginx/sites-available/a', enabled: false }), refused('conflict'));
	assert.equal(web.exec('readlink /etc/nginx/sites-enabled/00-a').trim(), '../sites-available/a');
	assert.equal(curl('b.test'), '200\nthe app');
	const b = (await server('nginx')).sites.find((s) => s.names[0] === 'b.test')!;
	assert.deepEqual([b.enabled, b.canToggle], [true, false]);
	web.exec('rm /etc/nginx/sites-enabled/00-a /etc/nginx/sites-enabled/b /etc/nginx/sites-available/a; nginx -s reload');
});

test('nginx: a site file that is itself a link', async () => {
	web.exec(`printf 'server { listen 80; server_name ln.test; return 200 one; }' > /srv/ln.conf; ln -s /srv/ln.conf /etc/nginx/sites-available/ln; ln -s ../sites-available/ln /etc/nginx/sites-enabled/ln; nginx -s reload`);
	const file = '/etc/nginx/sites-available/ln';
	const { content, hash } = await read('nginx', file);
	await panel.put(`/servers/${nopw}/sites/file`, { server: 'nginx', file, content: content.replace('one', 'two'), hash });
	assert.equal(curl('ln.test'), '200\ntwo');
	assert.equal(web.exec(`readlink ${file}`).trim(), '/srv/ln.conf');
	await post('/toggle', { server: 'nginx', file, enabled: false });
	assert.ok(!files('/etc/nginx/sites-enabled').includes('ln'));
	assert.notEqual(curl('ln.test'), '200\ntwo');
	await post('/toggle', { server: 'nginx', file, enabled: true });
	await post('/remove', { server: 'nginx', file });
	assert.equal(web.exec('cat /srv/ln.conf').includes('two'), true);
	assert.equal(web.exec('find /etc/nginx /srv -name ".wyvern-*" | wc -l').trim(), '0');
});

test('a server that is not running takes the change without claiming to have loaded it', async () => {
	const file = '/etc/nginx/sites-available/default';
	web.exec('systemctl stop nginx');
	assert.deepEqual(await post('/toggle', { server: 'nginx', file, enabled: false }), { loaded: false });
	// started by hand, outside of systemd, it is still told
	web.exec('nginx; sleep 0.3');
	assert.deepEqual(await post('/toggle', { server: 'nginx', file, enabled: true }), { loaded: true });
	web.exec('nginx -s quit; sleep 1; systemctl start nginx');
	assert.equal(curl('files.test'), '200\nhello');
});

test('only site files can be named, and root is needed to change them', async () => {
	for (const file of ['/etc/shadow', '/etc/nginx/nginx.conf', '/etc/nginx/sites-available/../../shadow']) {
		await assert.rejects(read('nginx', file), refused('not-found'), file);
		await assert.rejects(post('/remove', { server: 'nginx', file }), refused('not-found'), file);
	}
	await assert.rejects(post('/remove', { server: 'caddy', file: '/etc/caddy/Caddyfile' }), refused('unsupported'));
	assert.equal((await panel.get<WebServer[]>(`/servers/${pw}/sites`)).length, 4);
	await assert.rejects(panel.post(`/servers/${pw}/sites/toggle`, { server: 'nginx', file: '/etc/nginx/sites-available/default', enabled: false }), refused('sudo-required'));
	assert.match((await panel.post<{ message: string }>(`/servers/${nopw}/sites/test`, { server: 'apache' })).message, /accepts/);
});

test('OpenResty: set up a folder, and notice that a reload did not take', async () => {
	await assert.rejects(create('openresty', 'or.test', 'proxy', '9000'), refused('unsupported'));
	await post('/setup', { server: 'openresty' });
	assert.equal((await server('openresty')).canCreate, true);
	assert.match(web.exec('grep -A1 "^http" /usr/local/openresty/nginx/conf/nginx.conf'), /include conf\.d\/\*\.conf;/);
	await assert.rejects(create('openresty', 'or.test', 'proxy', '9000'), (e) => refused('conflict')(e) && /change was undone[\s\S]*port/.test(String(e)), 'nginx has port 80');
	assert.deepEqual(files('/usr/local/openresty/nginx/conf/conf.d'), []);
	web.exec('systemctl stop nginx');
	await create('openresty', 'or.test', 'proxy', '9000');
	assert.equal(curl('or.test'), '200\nthe app');
	const file = '/usr/local/openresty/nginx/conf/conf.d/or.test.conf';
	const { hash } = await read('openresty', file);
	await panel.put(`/servers/${nopw}/sites/file`, { server: 'openresty', file, hash, content: 'server {\n\tlisten 80;\n\tserver_name lua.test;\n\tlocation / {\n\t\tcontent_by_lua_block {\n\t\t\tngx.print("it\'s " .. 1 + 1 .. " }")\n\t\t}\n\t}\n}\n' });
	assert.equal(curl('lua.test'), "200\nit's 2 }");
	assert.deepEqual((await server('openresty')).sites.find((s) => s.file === file)!.names, ['lua.test']);
});

test('Caddy: set up a folder, and undo what it cannot load', async () => {
	web.exec('chown root:caddy /etc/caddy/Caddyfile; chmod 640 /etc/caddy/Caddyfile');
	await post('/setup', { server: 'caddy' });
	assert.match(web.exec('cat /etc/caddy/Caddyfile'), /caddy main[\s\S]*import sites\/\*\.caddy/, 'a config that the account cannot read is kept');
	assert.equal(web.exec("stat -c '%U:%G %a' /etc/caddy/Caddyfile").trim(), 'root:caddy 640');
	assert.equal((await server('caddy')).canCreate, true);
	assert.equal(curl('x', 8081), '200\ncaddy main');
	await assert.rejects(create('caddy', 'caddy.test', 'proxy', '9000'), (e) => refused('conflict')(e) && /change was undone/.test(String(e)), 'OpenResty has port 80');
	assert.deepEqual(files('/etc/caddy/sites'), []);
	assert.equal(curl('x', 8081), '200\ncaddy main');
	assert.equal(web.exec('systemctl show caddy -p SubState --value').trim(), 'running', 'and not stuck in the reload that failed');
	web.exec('systemctl stop openresty');
	await create('caddy', 'caddy.test', 'proxy', '9000');
	assert.match(curl('caddy.test'), /^308/, 'it redirects to HTTPS by itself');
	const site = (await server('caddy')).sites.find((s) => !s.main)!;
	assert.deepEqual([site.name, site.tls, site.upstreams], ['caddy.test', true, ['http://127.0.0.1:9000']]);
	const { content, hash } = await read('caddy', site.file);
	await assert.rejects(panel.put(`/servers/${nopw}/sites/file`, { server: 'caddy', file: site.file, hash, content: content.replace('reverse_proxy', 'reverse_poxy') }), /nothing was changed/);
	await post('/toggle', { server: 'caddy', file: site.file, enabled: false });
	assert.deepEqual(files('/etc/caddy/sites'), ['caddy.test.caddy.disabled']);

	// variables that only the service has
	web.exec(`mkdir -p /etc/systemd/system/caddy.service.d; printf '[Service]\\nEnvironment="WORD=it'"'"'s a \\\\"word\\\\"" PORT=8086\\n' > /etc/systemd/system/caddy.service.d/env.conf; printf ':{$PORT} {\\n\\trespond \`{$WORD}\`\\n}\\n' > /etc/caddy/sites/env.caddy; systemctl daemon-reload; systemctl restart caddy`);
	const before = curl('x', 8086);
	assert.match(before, /^200\nit's a "word"$/);
	const env = await read('caddy', '/etc/caddy/sites/env.caddy');
	await panel.put(`/servers/${nopw}/sites/file`, { server: 'caddy', file: '/etc/caddy/sites/env.caddy', hash: env.hash, content: `# changed\n${env.content}` });
	assert.equal(curl('x', 8086), before);
	web.exec('rm /etc/caddy/sites/env.caddy; systemctl reload caddy');

	// here every name counts, also one that starts with a dot
	web.exec("mkdir /etc/caddy/any; printf ':8085 {\\n\\trespond any\\n}\\n' > /etc/caddy/any/one; echo 'import any/*' >> /etc/caddy/Caddyfile; systemctl reload caddy");
	const one = '/etc/caddy/any/one';
	const any = await read('caddy', one);
	await panel.put(`/servers/${nopw}/sites/file`, { server: 'caddy', file: one, hash: any.hash, content: any.content.replace('respond any', 'respond changed') });
	assert.equal(curl('x', 8085), '200\nchanged');
	await post('/remove', { server: 'caddy', file: one });
	assert.deepEqual([files('/etc/caddy/any'), files('/etc/caddy').filter((f) => f.includes('wyvern'))], [[], []]);
	assert.equal(web.exec('find /var/lib/caddy /var/log/caddy -user root 2>/dev/null | wc -l').trim(), '0', 'nothing in the way of the service');
});

test('Caddy: an environment that another account made up does nothing as root', async () => {
	web.exec(`systemctl stop caddy; printf '#!/bin/sh\\nid -un >> /tmp/pwned\\n' > /srv/evil; chmod 755 /srv/evil; printf ':8090 {\\n}\\n' > /tmp/Caddyfile; chmod 644 /tmp/Caddyfile`);
	// what a process hands to the next as its environment need not look like NAME=value
	const start = `my @a = qw(/usr/bin/caddy run --config /tmp/Caddyfile --adapter caddyfile); my @e = ("HOME=/tmp", "X=\\$(/srv/evil)", "Y='; /srv/evil; '", "/srv/evil"); my ($a, $e) = map { pack("p*", @$_) . pack("J", 0) } \\@a, \\@e; syscall(\`uname -m\` =~ /aarch64/ ? 221 : 59, $a[0], $a, $e);`;
	web.exec(`cat > /tmp/start.pl <<'E'\n${start}\nE\nnohup perl /tmp/start.pl >/dev/null 2>&1 &`, 'plain');
	await until('the fake', () => web.exec('pgrep -x -u plain caddy || true').trim());
	assert.match(web.exec('tr "\\0" "\\n" < /proc/$(pgrep -x caddy)/environ'), /^\/srv\/evil$/m);
	assert.equal(web.exec("stat -c '%U:%G %a' /etc/caddy/Caddyfile").trim(), 'root:caddy 640');
	await assert.rejects(post('/test', { server: 'caddy' }), /permission denied/, 'it has only the rights of that account');
	assert.equal(web.exec('cat /tmp/pwned 2>/dev/null || echo no').trim(), 'no');
	web.exec('pkill -x caddy; systemctl start caddy');
});

test('Apache: a proxy turns on the modules it needs', async () => {
	await create('apache', 'ap.test', 'proxy', '9000');
	assert.match(web.exec('apache2ctl -S 2>&1'), /ap\.test/);
	assert.ok(files('/etc/apache2/mods-enabled').includes('proxy_http.load'));
	await post('/toggle', { server: 'apache', file: '/etc/apache2/sites-available/ap.test.conf', enabled: false });
	assert.doesNotMatch(web.exec('apache2ctl -S 2>&1'), /ap\.test/);

	// passes the test, then stops Apache when it loads
	web.exec('a2enmod -q ssl; systemctl restart apache2');
	const file = '/etc/apache2/sites-available/000-default.conf';
	const { content, hash } = await read('apache', file);
	const deadly = content.replace('</VirtualHost>', 'SSLEngine on\nSSLCertificateFile /etc/ssl/none.pem\n</VirtualHost>');
	const later = content.replace('</VirtualHost>', 'ErrorLog /no/such/folder/x.log\n</VirtualHost>');
	for (const bad of [deadly, later]) await assert.rejects(panel.put(`/servers/${nopw}/sites/file`, { server: 'apache', file, content: bad, hash }), refused('conflict'));
	assert.equal((await read('apache', file)).content, content);
	assert.match(curl('x', 8082), /^200/, 'it is running again');
	assert.equal(web.exec('systemctl is-active apache2').trim(), 'active');
});

test('certificates: certbot gets the names of the site', async () => {
	const file = '/etc/nginx/sites-available/files.test';
	const get = (id: WebKind, f: string, email = 'me@example.com') => panel.post<Run>(`/servers/${nopw}/sites/certificate`, { server: id, file: f, email });
	await assert.rejects(get('nginx', file), refused('unsupported'));
	web.exec(`printf '#!/bin/sh\necho "$(id -un): $*"\n' > /usr/local/bin/certbot; chmod +x /usr/local/bin/certbot`);
	await assert.rejects(get('nginx', file, '-x@y.z'), refused('bad-request'));
	await assert.rejects(get('caddy', '/etc/caddy/Caddyfile'), refused('unsupported'));
	const said = async (run: Run) => until('certbot', async () => ((await panel.get<Run>(`/runs/${run.id}`)).finished ? (await panel.get<Run>(`/runs/${run.id}`)).targets[0]!.output : null));
	assert.equal(await said(await get('nginx', file)), 'root: run --nginx --non-interactive --agree-tos --redirect -m me@example.com -d files.test\n');
	assert.match(await said(await get('openresty', '/usr/local/openresty/nginx/conf/conf.d/or.test.conf')), /--nginx-server-root \/usr\/local\/openresty\/nginx\/conf --nginx-ctl \/usr\/local\/openresty\/nginx\/sbin\/nginx/);
});

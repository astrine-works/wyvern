import assert from 'node:assert/strict';
import { test } from 'node:test';
import { siteConfig } from '../../src/server/actions/sites.ts';
import { email, Input, newSite } from '../../src/server/input.ts';
import { apacheFacts, apacheIncludes, caddyFacts, caddyImports, caddyPort, nginxFacts, nginxIncludes } from '../../src/server/parse/sites.ts';

test('nginx: sites, backends that are not sites, and Lua', () => {
	const f = nginxFacts(`
upstream app { server 10.0.0.1:80; server 10.0.0.2:80; }
server { # comment with } and server {
	listen 443 ssl; listen [::]:443 ssl;
	server_name example.com "www.example.com" ~^api\\d{1,3}\\.example\\.com$ _;
	root /var/www/ex;
	content_by_lua_block {
		-- it's a trap }
		local s = "}" .. '{'
		if s then ngx.say("server_name fake.test;") end
	}
	location /api { proxy_pass http://app; }
	location ~ \\.php$ { fastcgi_pass unix:/run/php.sock; root /var/www/php; }
}
server { listen 80; server_name example.com; return 301 https://$host$request_uri; }
stream { server { listen 5432; proxy_pass db:5432; } }`);
	assert.equal(f.blocks, 2);
	assert.deepEqual(f.names.slice(0, 2), ['example.com', 'www.example.com']);
	assert.ok(!f.names.includes('fake.test') && !f.names.includes('_'));
	assert.deepEqual([f.roots, f.tls], [['/var/www/ex', '/var/www/php'], true]);
	assert.deepEqual(f.upstreams.slice().sort(), ['db:5432', 'http://app', 'unix:/run/php.sock']);
	assert.deepEqual(nginxIncludes('include modules/*.conf;\nhttp { include mime.types; include /etc/nginx/sites-enabled/*; server { include snippets/*.conf; } }'), ['mime.types', '/etc/nginx/sites-enabled/*']);
	const began = Date.now();
	nginxFacts('a{'.repeat(100_000));
	apacheFacts(`ServerName${' '.repeat(100_000)}a\rb`);
	caddyFacts(`${' #'.repeat(50_000)}\rx`);
	assert.ok(Date.now() - began < 2000, 'a hostile config cannot hold up the panel');
	for (const broken of ['server {', '}}}', 'a "b', "x_by_lua_block { '", 'server { server_name \\', '{{{;;;']) nginxFacts(broken);
});

test('Caddy: blocks, snippets, global options and a file without braces', () => {
	const f = caddyFacts(`{
	email me@example.com
}
(common) {
	reverse_proxy hidden:1
}
example.com, www.example.com,
api.example.com {
	import common
	root * /srv/www # the root
	reverse_proxy /api/* localhost:3000 localhost:3001
	handle /x {
		php_fastcgi unix//run/php.sock
	}
}
http://plain.test {
	respond "hi {"
}
import sites/*.caddy`);
	assert.deepEqual([f.blocks, f.names, f.roots, f.upstreams, f.tls], [2, ['example.com', 'www.example.com', 'api.example.com', 'http://plain.test'], ['/srv/www'], ['localhost:3000', 'localhost:3001', 'unix//run/php.sock'], true]);
	const bare = caddyFacts('example.com\n\nroot * /srv\nreverse_proxy app:80 {\n\theader_up X y\n}\nfile_server\n');
	assert.deepEqual([bare.blocks, bare.names, bare.roots, bare.upstreams], [1, ['example.com'], ['/srv'], ['app:80']]);
	assert.equal(caddyFacts(':80 {\n\tfile_server\n}').tls, false);
	assert.equal(caddyFacts('{\n\tdebug\n}\n').blocks, 0);
	assert.deepEqual(caddyImports('import sites/*.caddy\nimport snippet\na.test {\n\timport common\n}\nimport /etc/caddy/conf.d/*'), ['sites/*.caddy', '/etc/caddy/conf.d/*']);
});

test('Apache: virtual hosts and includes', () => {
	const f = apacheFacts(`<VirtualHost *:443>
	ServerName "https://example.com:443"
	ServerAlias www.example.com \\
		old.example.com
	DocumentRoot "/var/www/my site"
	ProxyPass /static !
	ProxyPass / http://127.0.0.1:3000/
	SSLEngine on
	# ServerName commented.test
</VirtualHost>`);
	assert.deepEqual([f.blocks, f.names, f.roots, f.upstreams, f.tls], [1, ['example.com', 'www.example.com', 'old.example.com'], ['/var/www/my site'], ['http://127.0.0.1:3000/'], true]);
	assert.deepEqual(apacheIncludes('IncludeOptional sites-enabled/*.conf\n#Include no\nInclude "conf.d/*.conf"'), ['sites-enabled/*.conf', 'conf.d/*.conf']);
});

test('what a new site is made of cannot leave its place in the config', () => {
	const site = (names: string, type: string, target: string) => newSite(new Input({ names, type, target }));
	assert.deepEqual(site('Example.com, www.example.com *.example.com', 'proxy', '3000'), { names: ['example.com', 'www.example.com', '*.example.com'], type: 'proxy', target: 'http://127.0.0.1:3000' });
	assert.equal(site('a.test', 'proxy', 'https://[::1]:8443/').target, 'https://[::1]:8443');
	assert.equal(site('a.test', 'proxy', 'app:80').target, 'http://app:80');
	assert.equal(site('a.test', 'folder', '/srv/../srv/a').target, '/srv/a');
	for (const names of ['', 'a;b', 'a.test{', '../x', 'a.test\0', '$host', '-a.test', 'a.test.', '*']) assert.throws(() => site(names, 'proxy', '3000'), names);
	for (const t of ['3000;', 'http://a b', 'http://a/x', 'http://a:99999', 'http://$host', 'file:///x', 'http://u@h', '99999']) assert.throws(() => site('a.test', 'proxy', t), t);
	for (const t of ['srv', '/', '/a b', '/a;b', '/a$b', '/a"', '/a\n{', '/{x}']) assert.throws(() => site('a.test', 'folder', t), t);
	assert.throws(() => email('--help@x.test'));
	assert.throws(() => email('a b@x.test'));
	for (const [id, facts] of [['nginx', nginxFacts], ['caddy', caddyFacts], ['apache', apacheFacts]] as const) {
		const proxy = facts(siteConfig(id, site('a.test b.test', 'proxy', '3000')));
		assert.deepEqual([proxy.blocks, proxy.names, proxy.upstreams[0]!.replace(/\/$/, '')], [1, ['a.test', 'b.test'], 'http://127.0.0.1:3000'], id);
		assert.deepEqual(facts(siteConfig(id, site('a.test', 'folder', '/srv/a'))).roots, ['/srv/a'], id);
	}
});

test('a main config of empty lines does not stall the panel', () => {
	const start = performance.now();
	assert.equal(caddyPort('\n'.repeat(200_000), 'a.test'), null);
	assert.ok(performance.now() - start < 200);
});

test('ports that a link has to name', () => {
	const nginx = (listen: string) => nginxFacts(`server { ${listen} server_name a.test; }`).port;
	assert.deepEqual(['listen 80;', 'listen [::]:80;', 'listen 8080;', 'listen 127.0.0.1:81 default_server;', 'listen 80; listen 8443 ssl;', 'listen 443 ssl;', 'listen unix:/x.sock;', ''].map(nginx), [null, null, 8080, 81, 8443, null, null, null]);
	assert.deepEqual(['*:80', '*:8082', '[::1]:81'].map((h) => apacheFacts(`<VirtualHost ${h}>\nServerName a.test\n</VirtualHost>`).port), [null, 8082, 81]);
	const main = '{\n\thttp_port 8081\n\thttps_port 8444\n}\n';
	assert.deepEqual(['a.test', 'http://a.test', 'a.test:9000', ':8082'].map((n) => caddyPort(main, n)), [8444, 8081, null, null]);
	assert.equal(caddyPort('', 'a.test'), null);
});

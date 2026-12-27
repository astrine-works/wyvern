import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { FoundRepo, GitHubIssue, GitHubPull, GitHubPullDetail, GitHubRepo, GitHubRun, GitHubStatus, RepoChanges, RepoDetail, RepoView, Run } from '../../src/shared/api.ts';
import { FakeGitHub, TOKEN } from '../github.ts';
import { quote } from '../../src/server/ssh/sh.ts';
import { ApiFailure, sleep, Target, TestPanel, until } from '../harness.ts';

const panel = new TestPanel();
let hub: FakeGitHub;
let debian: Target;
let nopw = 0;
let pw = 0;
const refused = (code: string) => (e: unknown) => e instanceof ApiFailure && e.code === code;
const q = (path: string) => `?path=${encodeURIComponent(path)}`;
const detail = (id: number, path: string) => panel.get<RepoDetail>(`/servers/${id}/repo${q(path)}`);
const act = (id: number, action: string, path: string, body: object = {}) => panel.post(`/servers/${id}/repo/${action}`, { path, ...body });
const add = (id: number, path: string) => panel.post<{ path: string }>(`/servers/${id}/repos`, { path });
const ended = (run: Run) => until(`"${run.title}" to end`, async () => {
	const r = await panel.get<Run>(`/runs/${run.id}`);
	return r.finished ? r.targets[0]! : null;
}, 60_000);

before(async () => {
	hub = await new FakeGitHub().start();
	panel.github = hub.app;
	await panel.start();
	await panel.setup();
	debian = new Target('debian');
	await debian.booted();
	nopw = await panel.addServer(debian, 'nopw');
	pw = await panel.addServer(debian, 'pw');
	// "GitHub" is an account on the same machine, reached over SSH like the real one
	debian.exec('useradd -m git && install -d -o git -m 700 /home/git/.ssh && install -d -o nopw /srv/hub /srv/www && ln -s /srv/hub /home/git/acme');
	debian.as(
		'nopw',
		`git init -q --bare -b main /srv/hub/app.git && git init -q -b main /tmp/seed && cd /tmp/seed && git config user.name Seed && git config user.email seed@example.com
		echo one > a.txt && git add . && git commit -qm 'First: "quoted"' && echo two > b.txt && git add . && git commit -qm Second && git push -q /srv/hub/app.git main
		mkdir -p ~/code && git clone -q /srv/hub/app.git ~/code/app && cd ~/code/app && git config user.name Dev && git config user.email dev@example.com`,
	);
});
after(async () => {
	await panel.close();
	hub.stop();
	debian?.stop();
});
const app = '/home/nopw/code/app';

test('finding repos starts nothing inside them', async () => {
	debian.as('nopw', `mkdir -p ~/.nvm ~/trap && git init -q ~/.nvm && git init -q ~/trap && cd ~/trap && git config core.fsmonitor 'touch /tmp/pwned; false' && git remote add origin https://me:s3cret@github.com/acme/trap.git`);
	const found = await panel.get<FoundRepo[]>(`/servers/${nopw}/repos/found`);
	assert.deepEqual(found.find((r) => r.path === app), { path: app, branch: 'main', remote: '/srv/hub/app.git' });
	assert.equal(found.find((r) => r.path.endsWith('/trap'))!.remote, 'https://github.com/acme/trap.git', 'a password in a remote stays on the server');
	assert.ok(!found.some((r) => r.path.includes('.nvm')));
	assert.equal(debian.exec('ls /tmp/pwned 2>/dev/null || echo no').trim(), 'no');
	await assert.rejects(detail(nopw, '/home/nopw/trap'), refused('not-found'), 'git only runs in repos that were added');
	assert.deepEqual(await panel.get(`/servers/${nopw}/repos`), []);
});

test('add, look, change, commit and push', async () => {
	assert.equal((await add(nopw, `${app}/`)).path, app);
	await assert.rejects(add(nopw, '/etc'), refused('bad-request'));
	await assert.rejects(add(nopw, '/nope'), refused('not-found'));
	let d = await detail(nopw, app);
	assert.deepEqual(d.commits.map((c) => [c.subject, c.author]), [['Second', 'Seed'], ['First: "quoted"', 'Seed']]);
	const s = d.repo.status!;
	assert.deepEqual([s.owner, s.branch, s.upstream, s.ahead, s.behind, s.changed, s.busy], ['nopw', 'main', 'origin/main', 0, 0, 0, null]);

	const odd = `-x $(touch pwned) 'q' "é*.txt`;
	debian.as('nopw', `cd ~/code/app && echo changed > a.txt && git mv b.txt c.txt && printf hi > ./${quote(odd)} && echo no > left.txt`);
	const c = await panel.get<RepoChanges>(`/servers/${nopw}/repo/changes${q(app)}`);
	assert.deepEqual(c.files.map((f) => [f.path, f.from, f.kind]).sort(), [['a.txt', null, 'modified'], ['c.txt', 'b.txt', 'renamed'], [odd, null, 'added'], ['left.txt', null, 'added']].sort());
	assert.match(c.diff, /-one\n\+changed/);
	assert.equal(c.author, 'Dev <dev@example.com>');
	await act(nopw, 'commit', app, { message: 'A "message"\n\nwith a $(body)', files: ['a.txt', 'b.txt', 'c.txt', odd] });
	d = await detail(nopw, app);
	assert.deepEqual([d.commits[0]!.subject, d.repo.status!.ahead, d.repo.status!.changed], ['A "message"', 1, 1]);
	assert.equal(debian.as('nopw', 'cd ~/code/app && git log -1 --format=%b && ls pwned 2>/dev/null || true').trim(), 'with a $(body)');
	assert.equal(debian.as('nopw', 'cd ~/code/app && git show --name-only --format= HEAD | wc -l').trim(), '3');

	await act(nopw, 'push', app);
	assert.equal((await detail(nopw, app)).repo.status!.ahead, 0);
	await act(nopw, 'commit', app, { message: 'The rest', name: 'Someone', email: 'else@example.com' });
	assert.equal((await detail(nopw, app)).commits[0]!.author, 'Someone');
	await act(nopw, 'push', app);
	await assert.rejects(act(nopw, 'commit', app, { message: 'Nothing left' }), refused('remote'));

	debian.as('nopw', 'cd ~/code/app && git checkout -q -b side HEAD~1 && echo side > a.txt && git commit -qam side && git checkout -q main && echo main > a.txt && git commit -qam main && (git merge -q side || true)');
	d = await detail(nopw, app);
	assert.deepEqual([d.repo.status!.busy, d.repo.status!.conflicts], ['merge', 1]);
	await assert.rejects(act(nopw, 'commit', app, { message: 'Part', files: ['a.txt'] }), /merge is in progress/);
	assert.equal((await detail(nopw, app)).repo.status!.conflicts, 1, 'the refusal leaves the merge as it was');
	debian.as('nopw', 'cd ~/code/app && git merge --abort && git reset -q --hard origin/main && git branch -q -D side');
});

test('branches, fetch and pull', async () => {
	debian.as('nopw', 'git clone -q /srv/hub/app.git ~/other && cd ~/other && git config user.name O && git config user.email o@example.com && git checkout -q -b feature/x && echo f > f && git add . && git commit -qm Feature && git push -q origin feature/x && git checkout -q main && echo m > m && git add . && git commit -qm "More on main" && git push -q');
	await act(nopw, 'fetch', app);
	let d = await detail(nopw, app);
	assert.equal(d.repo.status!.behind, 1);
	assert.ok(d.repo.status!.fetched! > Date.now() - 60_000);
	assert.deepEqual(d.branches.map((b) => [b.name, b.remote, b.current]).sort(), [['main', false, true], ['origin/feature/x', true, false]]);
	await act(nopw, 'pull', app);
	assert.equal((await detail(nopw, app)).commits[0]!.subject, 'More on main');
	await act(nopw, 'switch', app, { branch: 'feature/x' });
	await act(nopw, 'switch', app, { branch: 'mine', create: true });
	d = await detail(nopw, app);
	assert.deepEqual([d.repo.status!.branch, d.repo.status!.upstream], ['mine', null]);
	await act(nopw, 'push', app);
	assert.equal((await detail(nopw, app)).repo.status!.upstream, 'origin/mine', 'the first push of a branch sets its upstream');
	for (const branch of ['--help', '-f', 'a..b', 'x y', '@{-1}', 'a.lock']) await assert.rejects(act(nopw, 'switch', app, { branch }), refused('bad-request'), branch);
	await assert.rejects(act(nopw, 'switch', app, { branch: 'nope' }), refused('remote'));
	await act(nopw, 'switch', app, { branch: 'main' });
});

test("someone else's repo is used as its owner, never as root", async () => {
	debian.exec(`install -d -o plain /srv/plain /srv/rooted
		su -s /bin/sh plain -c 'cd /srv/plain && git init -q -b main . && git config user.name P && git config user.email p@example.com && echo x > x && git add . && git commit -qm P && printf "#!/bin/sh\\nid -un > /srv/plain/who\\n" > .git/hooks/post-checkout && chmod +x .git/hooks/post-checkout'
		chown root /srv/rooted; cd /srv/rooted && git init -q -b main .`);
	await add(nopw, '/srv/plain');
	assert.equal((await detail(nopw, '/srv/plain')).repo.status!.owner, 'plain');
	await act(nopw, 'switch', '/srv/plain', { branch: 'other', create: true });
	assert.equal(debian.exec('cat /srv/plain/who').trim(), 'plain');

	await assert.rejects(add(pw, '/srv/rooted'), refused('sudo-required'));
	await panel.post(`/servers/${pw}/sudo`, { password: 'sudo-secret' });
	await add(pw, '/srv/rooted');
	const [r] = await panel.get<RepoView[]>(`/servers/${pw}/repos`);
	assert.deepEqual([r!.status!.owner, r!.status!.branch, r!.status!.last], ['root', 'main', null], 'a repo without commits');
	await panel.delete(`/servers/${pw}/sudo`);
	const [locked] = await panel.get<RepoView[]>(`/servers/${pw}/repos`);
	assert.deepEqual([locked!.status, locked!.error!.code], [null, 'sudo-required']);
	await panel.delete(`/servers/${pw}/repos${q('/srv/rooted')}`);
	assert.deepEqual(await panel.get(`/servers/${pw}/repos`), []);
	assert.ok(debian.exec('ls -d /srv/rooted/.git'), 'removing leaves the files alone');
});

test('deploy pulls and then runs the script as the owner or as root', async () => {
	const deploy = async (script: string, sudo = false) => {
		await panel.put(`/servers/${nopw}/repo/deploy`, { path: app, deploy: script, sudo });
		return ended(await panel.post<Run>(`/servers/${nopw}/repo/deploy`, { path: app }));
	};
	debian.as('nopw', 'cd ~/other && echo d > d && git add . && git commit -qm "To deploy" && git push -q');
	let t = await deploy(`id -un; pwd; git log -1 --format=%s; echo "it's $((1+1))"`);
	assert.equal(t.status, 'done', t.output);
	assert.match(t.output, /nopw\n\/home\/nopw\/code\/app\nTo deploy\nit's 2\n$/);
	debian.as('nopw', `cd ~/other && echo h > h && git add . && git commit -qm Hook && git push -q && printf '#!/bin/sh\\nenv > /tmp/hook-env\\n' > ~/code/app/.git/hooks/post-merge && chmod +x ~/code/app/.git/hooks/post-merge`);
	t = await deploy('id -un; : t0psecret; ps -eo args | grep -c "t0psecre[t]"', true);
	assert.match(t.output, /root\n0\n$/);
	assert.doesNotMatch(debian.exec('cat /tmp/hook-env; rm /tmp/hook-env /home/nopw/code/app/.git/hooks/post-merge'), /t0psecret/, 'a hook does not see a script that runs as root');
	assert.equal(debian.exec(`find ${app} -user root | wc -l`).trim(), '0', 'the pull itself never runs as root');
	t = await deploy('echo before; exit 3; echo after');
	assert.deepEqual([t.status, t.code, /after/.test(t.output)], ['failed', 3, false]);
	debian.as('nopw', 'cd ~/code/app && git commit -q --allow-empty -m local && cd ~/other && echo e > e && git add . && git commit -qm diverged && git push -q');
	t = await deploy('echo should not run');
	assert.deepEqual([t.status, /should not run/.test(t.output)], ['failed', false], 'nothing runs when the pull fails');
});

test('clone, also into a folder only root can create', async () => {
	const clone = (body: object) => panel.post<Run>(`/servers/${nopw}/repos/clone`, body);
	for (const url of ['ext::sh -c id', '--upload-pack=id', 'file:///etc', '/srv/hub/app.git', 'https://-oProxyCommand=id/x', 'git@host:-x']) await assert.rejects(clone({ url, path: '/opt/x' }), refused('bad-request'), url);
	debian.as('nopw', 'git clone -q --bare /srv/hub/app.git /srv/www/app.git && cd /srv/www/app.git && git update-server-info');
	debian.exec('busybox httpd -p 127.0.0.1:8098 -h /srv/www');
	const t = await ended(await clone({ url: 'http://127.0.0.1:8098/app.git', path: '/opt/deep/app' }));
	assert.equal(t.status, 'done', t.output);
	assert.deepEqual(debian.exec('stat -c %U /opt/deep /opt/deep/app').trim().split('\n'), ['root', 'nopw']);
	assert.ok((await panel.get<RepoView[]>(`/servers/${nopw}/repos`)).some((r) => r.path === '/opt/deep/app'));
	await assert.rejects(clone({ url: 'http://127.0.0.1:8098/app.git', path: '/opt/deep/app' }), refused('conflict'));
	const failed = await ended(await clone({ url: 'http://127.0.0.1:8098/nope.git', path: '/opt/deep/nope' }));
	assert.equal(failed.status, 'failed');
	assert.ok(!(await panel.get<RepoView[]>(`/servers/${nopw}/repos`)).some((r) => r.path === '/opt/deep/nope'));
});

test('a password in a remote stays out of errors and the audit log', async () => {
	debian.exec('echo "/:me:other" > /tmp/auth.conf; busybox httpd -p 127.0.0.1:8097 -h /srv/www -c /tmp/auth.conf');
	debian.as('nopw', 'cd ~/code/app && git remote set-url origin http://t0ken@127.0.0.1:8097/app.git');
	const quiet = (e: unknown) => e instanceof ApiFailure && /127\.0\.0\.1/.test(e.message) && !e.message.includes('t0ken');
	await assert.rejects(act(nopw, 'fetch', app), quiet);
	await panel.put(`/servers/${nopw}/repo/deploy`, { path: app, deploy: '', sudo: false });
	const t = await ended(await panel.post<Run>(`/servers/${nopw}/repo/deploy`, { path: app }));
	assert.deepEqual([t.status, t.output.includes('t0ken'), t.output.includes('127.0.0.1')], ['failed', false, true]);
	assert.ok(!JSON.stringify(await panel.get('/audit')).includes('t0ken'));
	debian.as('nopw', 'cd ~/code/app && git remote set-url origin /srv/hub/app.git');
});

test('cancelling a deploy also stops it in a repo of another account', async () => {
	debian.exec(`su -s /bin/sh plain -c 'git init -q --bare -b other /srv/plain/.hub && cd /srv/plain && git remote add origin /srv/plain/.hub && git push -q -u origin other'`);
	await panel.put(`/servers/${nopw}/repo/deploy`, { path: '/srv/plain', deploy: 'echo started; sleep 4; touch /srv/plain/late', sudo: false });
	const run = await panel.post<Run>(`/servers/${nopw}/repo/deploy`, { path: '/srv/plain' });
	await until('the script', async () => (await panel.get<Run>(`/runs/${run.id}`)).targets[0]!.output.includes('started'));
	await panel.post(`/runs/${run.id}/cancel`);
	assert.equal((await ended(run)).status, 'cancelled');
	await sleep(5000);
	assert.equal(debian.exec('ls /srv/plain/late 2>/dev/null || echo no').trim(), 'no');
});

test('a clone into a link is kept under its real path, and thousands of files can be committed', async () => {
	debian.exec('install -d -o nopw /home/nopw/room && ln -s /home/nopw/room /srv/link');
	const t = await ended(await panel.post<Run>(`/servers/${nopw}/repos/clone`, { url: 'http://127.0.0.1:8098/app.git', path: '/srv/link' }));
	assert.equal(t.status, 'done', t.output);
	const path = '/home/nopw/room';
	assert.equal((await detail(nopw, path)).repo.status!.owner, 'nopw');
	debian.as('nopw', `cd ~/room && mkdir many && cd many && for i in $(seq 2500); do : > "a-file-with-quite-a-long-name-so-that-the-list-gets-long-$i.txt"; done`);
	const c = await panel.get<RepoChanges>(`/servers/${nopw}/repo/changes${q(path)}`);
	assert.equal(c.files.length, 2500);
	await act(nopw, 'commit', path, { message: 'é "many"\n', files: c.files.slice(1).map((f) => f.path), name: 'N', email: 'n@example.com' });
	const after = await detail(nopw, path);
	assert.deepEqual([after.repo.status!.changed, after.commits[0]!.subject], [1, 'é "many"']);
});

test('GitHub: connect with a code', async () => {
	await assert.rejects(panel.get('/github/repos'), refused('conflict'));
	const status = () => panel.get<GitHubStatus>('/github');
	let s = await panel.post<GitHubStatus>('/github/connect');
	assert.deepEqual([s.flow!.code, s.flow!.url, s.user], ['ABCD-1234', `${hub.url}/login/device`, null]);
	assert.ok(!JSON.stringify(s).includes('"device"'), 'the device code stays in the panel');
	hub.answer = 'access_denied';
	await until('the refusal', async () => (await status()).problem);
	hub.answer = 'authorization_pending';
	await panel.post('/github/connect');
	await until('a poll', () => hub.called('POST', '/login/oauth/access_token').length > 1);
	hub.answer = 'granted';
	await until('the login', async () => (await status()).user === 'octo');
	s = await status();
	assert.deepEqual([s.flow, s.problem], [null, null]);
	assert.ok(!JSON.stringify(s).includes(TOKEN));
	assert.ok(!panel.running.panel.settings.get('github')!.includes(TOKEN), 'the token is stored sealed');
});

test('GitHub: repos, pull requests, issues and runs', async () => {
	const base = '/github/repos/acme/app';
	assert.deepEqual((await panel.get<GitHubRepo[]>('/github/repos')).map((r) => [r.slug, r.archived, r.merge]), [['acme/app', false, ['squash', 'merge']], ['acme/old', true, ['squash', 'merge']]]);
	const [p] = await panel.get<GitHubPull[]>(`${base}/pulls`);
	assert.equal(p!.url, hub.url, 'a link that is not on GitHub is replaced');
	assert.equal((await panel.get<GitHubPullDetail>(`${base}/pulls/7`)).mergeable, true);
	await assert.rejects(panel.post(`${base}/pulls/7/merge`, { method: 'squash', sha: 'old' }), refused('remote'));
	await panel.post(`${base}/pulls/7/merge`, { method: 'squash', sha: 'abc123' });
	assert.deepEqual(hub.called('PUT', '/api/repos/acme/app/pulls/7/merge').at(-1)!.body, { merge_method: 'squash', sha: 'abc123' });
	const issues = await panel.get<GitHubIssue[]>(`${base}/issues`);
	assert.deepEqual(issues.map((i) => [i.number, i.author, i.labels, i.body]), [[3, 'ghost', ['bug'], '']]);
	await assert.rejects(panel.post(`${base}/issues`, { title: 'bad', body: '' }), /Validation Failed\. title is bad/);
	await panel.post(`${base}/issues`, { title: 'New', body: '' });
	await panel.post(`${base}/issues/3/comments`, { body: 'Hm' });
	await panel.post(`${base}/issues/3/state`, { state: 'closed' });
	const [run] = await panel.get<GitHubRun[]>(`${base}/runs`);
	assert.deepEqual([run!.state, run!.finished], ['failure', true]);
	await panel.post(`${base}/runs/${run!.id}`, { action: 'rerun-failed-jobs' });
	for (const bad of ['acme/..', 'acme/%2e%2e', '..%2f..%2fuser/x', 'acme/a%2fb']) await assert.rejects(panel.get(`/github/repos/${bad}/pulls`), bad);
	assert.ok(!hub.calls.some((c) => c.path.includes('..')));
});

test('GitHub: a server gets a key for one repo and never the token', async () => {
	debian.exec('chown -R git /srv/hub');
	hub.hostKeys = [debian.exec('cut -d" " -f1,2 /etc/ssh/ssh_host_ed25519_key.pub').trim(), 'not a key; id'];
	hub.onKey = (key) => debian.exec(`echo '${key}' >> /home/git/.ssh/authorized_keys; chown git /home/git/.ssh/authorized_keys`);
	const path = '/home/nopw/from-github';
	const t = await ended(await panel.post<Run>(`/servers/${nopw}/repos/clone`, { github: 'acme/app', path, write: false }));
	assert.equal(t.status, 'done', t.output);
	const { repo } = await detail(nopw, path);
	assert.deepEqual([repo.status!.github, repo.status!.remote], ['acme/app', 'git@localhost:acme/app.git']);
	assert.deepEqual(hub.keys.map((k) => [k.read_only, k.title]), [[true, 'wyvern: debian-nopw']]);
	await act(nopw, 'pull', path);

	await act(nopw, 'link', path, { github: 'acme/app', write: true });
	assert.deepEqual(hub.keys.map((k) => k.read_only), [false], 'the read-only key is replaced, not joined by a second one');
	await act(nopw, 'link', path, { github: 'acme/app', write: false });
	assert.deepEqual(hub.keys.map((k) => k.read_only), [false], 'a second copy cannot take the right to push from the first');
	assert.equal(hub.called('POST', '/api/repos/acme/app/keys').length, 2);
	assert.equal(debian.exec(`stat -c %a /home/nopw/.ssh/wyvern_acme_app`).trim(), '600');
	assert.equal(debian.exec(`grep -rl ${TOKEN} /home /root /tmp /srv /opt 2>/dev/null || echo none`).trim(), 'none');

	debian.exec('rm -f /etc/ssh/ssh_host_ed25519_key /etc/ssh/ssh_host_ed25519_key.pub; ssh-keygen -q -t ed25519 -N "" -f /etc/ssh/ssh_host_ed25519_key; /usr/sbin/sshd -p 2200 -h /etc/ssh/ssh_host_ed25519_key');
	debian.as('nopw', `cd ${path} && git remote set-url origin ssh://git@localhost:2200/srv/hub/app.git`);
	await assert.rejects(act(nopw, 'fetch', path), /verification failed/i, 'an impostor of GitHub is refused');
});

test('GitHub: a revoked token disconnects', async () => {
	hub.valid = false;
	await assert.rejects(panel.get('/github/repos?refresh=1'), refused('conflict'));
	const s = await panel.get<GitHubStatus>('/github');
	assert.deepEqual([s.user, /Connect again/.test(s.problem!)], [null, true]);
	assert.equal(panel.running.panel.settings.get('github'), null);
});

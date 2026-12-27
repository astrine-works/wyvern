import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchName, cloneUrl, repoSlug } from '../../src/server/input.ts';
import { cleanRemote, parseBranches, parseChanges, parseStatus, scrub, slugOf } from '../../src/server/parse/git.ts';

test('remotes lose their password and name their GitHub repo', () => {
	assert.equal(cleanRemote('https://user:tok@github.com/a/b.git'), 'https://github.com/a/b.git');
	assert.equal(cleanRemote('https://ghp_tok@github.com/a/b'), 'https://github.com/a/b');
	assert.equal(cleanRemote('https://me:p@s/s@host/r.git'), 'https://host/r.git');
	assert.equal(cleanRemote('ssh://git@host:22/a'), 'ssh://git@host:22/a');
	assert.equal(scrub("fatal: could not read Password for 'https://tok@host': no, see https://a:b@c/d"), "fatal: could not read Password for 'https://host': no, see https://c/d");
	assert.equal(cleanRemote('ssh://git:pw@host/a'), 'ssh://git@host/a');
	assert.equal(cleanRemote('git@github.com:a/b.git'), 'git@github.com:a/b.git');
	for (const r of ['git@github.com:a/b.c.git', 'https://github.com/a/b.c', 'https://x:y@github.com/a/b.c.git/', 'ssh://git@github.com:22/a/b.c.git']) assert.equal(slugOf(r, 'github.com'), 'a/b.c', r);
	for (const r of ['https://github.com.evil.test/a/b', 'https://gitlab.com/a/b', 'https://github.com/a', '/srv/a/b']) assert.equal(slugOf(r, 'github.com'), null, r);
});

test('a remote made to stall the panel does not', () => {
	const start = performance.now();
	const long = 'http://'.repeat(500_000);
	assert.equal(cleanRemote(long), long);
	assert.equal(cleanRemote(`${long}tok@host/r`), 'http://host/r');
	assert.ok(performance.now() - start < 1000);
});

test('status: diverged, detached, mid-rebase and empty', () => {
	const head = (lines: string[]) => ['git@github.com:a/b.git', 'abc\x1f1700000000\x1fAnn\x1fDo it', '', '1700000100', '# branch.oid abc', ...lines, ''].join('\n');
	const s = parseStatus(head(['# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -3', '1 .M N... 100644 100644 100644 a a file name', 'u UU N... 1 2 3 4 a b c x', '? new']), 'github.com');
	assert.deepEqual([s.branch, s.upstream, s.ahead, s.behind, s.changed, s.conflicts, s.github, s.last?.subject, s.fetched], ['main', 'origin/main', 2, 3, 3, 1, 'a/b', 'Do it', 1_700_000_100_000]);
	assert.equal(parseStatus(head(['# branch.head (detached)']), 'github.com').branch, null);
	const empty = parseStatus('\n\nrebase-merge\n0\n# branch.oid (initial)\n# branch.head main\n', 'github.com');
	assert.deepEqual([empty.remote, empty.last, empty.busy, empty.fetched, empty.changed], [null, null, 'rebase', null, 0]);
});

test('branches: a remote one that is checked out is listed once', () => {
	const line = (...f: string[]) => f.join('\x1f');
	const b = parseBranches([line('refs/heads/main', '1', 'origin/main', '*', ''), line('refs/remotes/origin/HEAD', '1', '', ' ', 'refs/remotes/origin/main'), line('refs/remotes/origin/main', '1', '', ' ', ''), line('refs/remotes/origin/feat/x', '2', '', ' ', '')].join('\n'));
	assert.deepEqual(b.map((x) => [x.name, x.remote, x.current]), [['main', false, true], ['origin/feat/x', true, false]]);
});

test('changes: renames, conflicts and a list that was cut off', () => {
	assert.deepEqual(parseChanges('R  new\0old\0 D gone\0UU both\0?? a\nb\0 M cut of').map((f) => [f.path, f.from, f.kind]), [['new', 'old', 'renamed'], ['gone', null, 'deleted'], ['both', null, 'conflict'], ['a\nb', null, 'added']]);
});

test('names and URLs that reach git', () => {
	for (const b of ['main', 'feat/x-1', 'v1.2', 'é', 'user@home']) assert.equal(branchName(b), b);
	for (const b of ['-x', '--orphan', 'a b', 'a..b', 'a~1', 'a^', 'a:b', 'x.lock', 'a//b', '/a', 'a/', '@', '@{u}', 'a\nb', '.a', 'a/.b', 'a.']) assert.throws(() => branchName(b), b);
	for (const u of ['https://github.com/a/b', 'https://host.test:8443/a.git', 'http://127.0.0.1/a', 'ssh://git@h/x', 'git@github.com:a/b.git', 'git://h/x']) assert.equal(cloneUrl(` ${u} `), u);
	for (const u of ['https://u:p@host.test/a.git', 'https://tok@github.com/a/b', 'http://h/x@y', 'ssh://a@b@c/x', 'ext::sh -c id', 'file:///x', '/x', '-x', 'https://-x/y', 'ssh://-oProxyCommand=id/x', 'git@-x:y', '-x@h:y', 'ssh://-x@h/y', 'git@h:-x', 'https://h/a b', 'https://h/a\nb', 'fd::3']) assert.throws(() => cloneUrl(u), u);
	assert.equal(repoSlug('a-b', 'c.d_e'), 'a-b/c.d_e');
	for (const [o, n] of [['..', 'x'], ['a', '..'], ['a', '.'], ['a/b', 'c'], ['a', 'b?c'], ['-a', 'b'], [undefined, 'x']] as const) assert.throws(() => repoSlug(o, n));
});

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { inSh, quote, runInput, sh, untilStdinCloses } from '../../src/server/ssh/sh.ts';

const nasty = ['', ' ', "it's", '"', '$(touch /tmp/wyvern-pwned)', '`id`', '; rm -rf /', '-rf', '\\', "\\'", "a\\\\'b", 'new\nline', '*', '~', '!!', '$HOME', '${x}', 'ünïcødé 🐉', '\t', '&&', '#', '>x', '%s'];

test('every argument reaches the program unchanged, through nested shells', () => {
	const out = execFileSync('sh', ['-c', inSh(sh`printf '%s\0' ${nasty}`).toString()], { encoding: 'utf8' });
	assert.deepEqual(out.split('\0').slice(0, -1), nasty);
	const deep = sh`sh -c ${sh`printf '%s\0' ${nasty}`.toString()}`;
	assert.deepEqual(execFileSync('bash', ['-c', inSh(deep).toString()], { encoding: 'utf8' }).split('\0').slice(0, -1), nasty);
});

test('NUL is refused', () => assert.throws(() => quote('a\0b')));

test('a followed command and its children end when stdin closes', async () => {
	const marker = `97${process.pid}`;
	const p = spawn('sh', ['-c', untilStdinCloses(sh`sleep ${marker} & sleep ${marker}; wait`).toString()], { stdio: ['pipe', 'pipe', 'inherit'] });
	const running = () => execFileSync('sh', ['-c', `pgrep -fc "^sleep ${marker}" || true`], { encoding: 'utf8' }).trim();
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(running(), '2');
	p.stdin.end();
	await once(p, 'close');
	assert.equal(running(), '0');
});

test('a script reaches its shell in full, off the command line, or does not run at all', async () => {
	const run = async (script: string, sent = Buffer.from(script)) => {
		const p = spawn('sh', ['-c', inSh(untilStdinCloses(runInput, Buffer.byteLength(script))).toString()], { stdio: ['pipe', 'pipe', 'pipe'] });
		let out = '';
		p.stdout.on('data', (d) => (out += d));
		p.stderr.on('data', (d) => (out += d));
		p.stdin.write(sent);
		if (sent.length < Buffer.byteLength(script)) p.stdin.end();
		const [code] = await once(p, 'close');
		return { out, code };
	};
	const secret = `hidden${process.pid}`;
	const seen = await run(`: ${secret}\ncat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' ' | grep -c 'hidde[n]${process.pid}'\nenv | grep -c WYVERN_INPUT\nexit 6\n`);
	assert.deepEqual(seen, { out: '0\n0\n', code: 6 });
	for (const text of nasty.filter((t) => t)) assert.equal((await run(`cat <<'E'\n${text}\nE\n`)).out, `${text}\n`);
	const cut = await run('echo ran; echo "é"; rm -rf /tmp/wyvern-none/x', Buffer.from('echo ran; echo "é"; rm -rf /tmp'));
	assert.equal(cut.code, 1);
	assert.doesNotMatch(cut.out, /^ran/m);
});

test('a followed command keeps its exit code when it ends by itself', async () => {
	const p = spawn('sh', ['-c', untilStdinCloses(sh`echo out; exit 7`).toString()], { stdio: ['pipe', 'pipe', 'inherit'] });
	let out = '';
	p.stdout.on('data', (d) => (out += d));
	const [code] = await once(p, 'close');
	assert.equal(code, 7);
	assert.equal(out, 'out\n');
});

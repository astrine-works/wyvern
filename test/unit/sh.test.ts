import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { inSh, quote, sh, untilStdinCloses } from '../../src/server/ssh/sh.ts';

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

test('a followed command keeps its exit code when it ends by itself', async () => {
	const p = spawn('sh', ['-c', untilStdinCloses(sh`echo out; exit 7`).toString()], { stdio: ['pipe', 'pipe', 'inherit'] });
	let out = '';
	p.stdout.on('data', (d) => (out += d));
	const [code] = await once(p, 'close');
	assert.equal(code, 7);
	assert.equal(out, 'out\n');
});

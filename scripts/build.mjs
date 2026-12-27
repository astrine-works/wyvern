import { spawnSync } from 'node:child_process';
import { chmodSync, rmSync } from 'node:fs';

process.chdir(new URL('..', import.meta.url).pathname);
rmSync('dist', { recursive: true, force: true });
const run = (bin, ...args) => {
	const { status } = spawnSync(`node_modules/.bin/${bin}`, args, { stdio: 'inherit' });
	if (status !== 0) process.exit(status ?? 1);
};
run('tsc', '-p', 'tsconfig.server.json');
run('vite', 'build');
chmodSync('dist/server/cli.js', 0o755);

// The panel from source on :7340, plus Vite on :5173. Open the Vite URL.
import { spawn } from 'node:child_process';

process.chdir(new URL('..', import.meta.url).pathname);
const children = [
	spawn('node', ['--watch', 'src/server/cli.ts', '--data-dir', '.dev-data', ...process.argv.slice(2)], { stdio: 'inherit' }),
	spawn('node_modules/.bin/vite', [], { stdio: 'inherit' }),
];
const stop = () => children.forEach((c) => c.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', stop);

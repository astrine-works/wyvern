// Records what each distro really prints for every command the parsers read.
// Needs docker. Run: node scripts/fixtures.ts
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { listenersCmd } from '../src/server/parse/network.ts';
import { probeCmd } from '../src/server/parse/probe.ts';
import { processesCmd } from '../src/server/parse/processes.ts';
import { servicesCmd, timersCmd } from '../src/server/parse/services.ts';
import { accountsCmd } from '../src/server/parse/system.ts';
import { listUpdatesCmd } from '../src/server/parse/updates.ts';
import { sampleCmd } from '../src/server/ssh/sampler.ts';
import { type Cmd, inSh } from '../src/server/ssh/sh.ts';
import { limits, systemdArgs } from '../test/targets/run-args.ts';

process.chdir(new URL('..', import.meta.url).pathname);
const distros = { debian: 'apt', ubuntu: 'apt', fedora: 'dnf', arch: 'pacman', alpine: 'apk' } as const;
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

for (const [distro, pkg] of Object.entries(distros) as [keyof typeof distros, (typeof distros)[keyof typeof distros]][]) {
	docker('build', '-q', '-t', `wyvern-test-${distro}`, '-f', `test/targets/${distro}.Dockerfile`, 'test/targets');
	const id = docker('run', '-d', '--rm', ...(distro === 'alpine' ? limits : systemdArgs), '--hostname', `${distro}-1`, `wyvern-test-${distro}`);
	try {
		const run = (cmd: Cmd, input = '') => {
			const r = spawnSync('docker', ['exec', '-i', id, 'sh', '-c', inSh(cmd).toString()], { input, encoding: 'utf8', maxBuffer: 2 ** 26 });
			return r.stdout;
		};
		const systemd = distro !== 'alpine';
		if (systemd) spawnSync('docker', ['exec', id, 'systemctl', 'is-system-running', '--wait']);
		if (distro === 'alpine') docker('exec', id, 'apk', 'update');
		if (distro === 'arch') spawnSync('docker', ['exec', id, 'pacman', '-Sy']);
		const out: Record<string, string> = {
			probe: run(probeCmd),
			sample: run(sampleCmd, '\n'),
			processes: run(processesCmd(systemd)),
			listeners: run(listenersCmd),
			accounts: run(accountsCmd),
			updates: run(listUpdatesCmd[pkg]),
		};
		if (systemd) {
			out.services = run(servicesCmd);
			out.timers = run(timersCmd);
		}
		mkdirSync(`test/fixtures/${distro}`, { recursive: true });
		for (const [name, text] of Object.entries(out)) writeFileSync(`test/fixtures/${distro}/${name}.txt`, text);
		console.log(distro, Object.entries(out).map(([k, v]) => `${k}:${v.length}`).join(' '));
	} finally {
		spawnSync('docker', ['kill', id]);
	}
}

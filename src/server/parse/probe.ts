import type { Access, Caps, PackageManager, SudoMode } from '../../shared/api.ts';
import { sh } from '../ssh/sh.ts';

export const probeCmd = sh`has() { command -v "$1" >/dev/null 2>&1; }
echo "hostname=$(uname -n)"
echo "kernel=$(uname -r)"
echo "arch=$(uname -m)"
echo "cpus=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo)"
sed -n 's/^ID=/os_id=/p; s/^PRETTY_NAME=/os_name=/p' /etc/os-release 2>/dev/null
if [ -d /run/systemd/system ]; then echo init=systemd; elif [ -d /run/openrc ]; then echo init=openrc; fi
for p in apt-get dnf pacman apk zypper; do if has $p; then echo pkg=$p; break; fi; done
if has docker; then
	if docker version >/dev/null 2>&1; then echo docker=direct; elif [ -S /var/run/docker.sock ]; then echo docker=sudo; fi
fi
if has journalctl; then
	if [ "$(id -u)" = 0 ] || id -Gn | tr ' ' '\n' | grep -qxE 'systemd-journal|adm'; then echo journal=direct; else echo journal=sudo; fi
fi
if has ufw; then echo ufw=1; fi
if has tmux; then echo tmux=1; fi
if has crontab; then echo crontab=1; fi
if ps --version 2>/dev/null | grep -q procps; then echo procps=1; fi
if [ "$(id -u)" = 0 ]; then echo sudo=root
elif ! has sudo; then echo sudo=none
elif sudo -n true 2>/dev/null; then echo sudo=nopasswd
else echo sudo=password; fi`;

const MAX_VALUE = 256;

/** The answers are kept and sent to every browser again and again, so only known and short ones count. */
export function parseProbe(text: string): Caps {
	const kv = new Map<string, string>();
	for (const line of text.split('\n')) {
		const at = line.indexOf('=');
		if (at > 0 && line.length <= MAX_VALUE) kv.set(line.slice(0, at), line.slice(at + 1).replace(/^(["'])(.*)\1$/, '$2'));
	}
	const get = (k: string) => kv.get(k) ?? '';
	const oneOf = <T extends string>(k: string, values: readonly T[]) => values.find((v) => v === get(k));
	const sudo: SudoMode = oneOf('sudo', ['root', 'nopasswd', 'password']) ?? 'none';
	// needing sudo for something is only useful where sudo can work
	const access = (k: string): Access | null => {
		const a = oneOf(k, ['direct', 'sudo']);
		return !a || (a === 'sudo' && sudo === 'none') ? null : a;
	};
	const pkg = oneOf('pkg', ['apt-get', 'dnf', 'pacman', 'apk', 'zypper']);
	return {
		hostname: get('hostname'),
		distro: get('os_name') || 'Linux',
		distroId: get('os_id') || 'linux',
		kernel: get('kernel'),
		arch: get('arch'),
		cpus: /^\d{1,5}$/.test(get('cpus')) ? Number(get('cpus')) || 1 : 1,
		init: oneOf('init', ['systemd', 'openrc']) ?? 'other',
		pkg: (pkg === 'apt-get' ? 'apt' : (pkg ?? null)) satisfies PackageManager | null,
		docker: access('docker'),
		journal: access('journal'),
		ufw: kv.has('ufw'),
		tmux: kv.has('tmux'),
		crontab: kv.has('crontab'),
		procps: kv.has('procps'),
		sudo,
	};
}

import type { PackageManager, Update } from '../../shared/api.ts';
import { type Cmd, sh } from '../ssh/sh.ts';

/** None of these need root. They read the package index as it was last refreshed, except dnf. */
export const listUpdatesCmd: Record<PackageManager, Cmd> = {
	apt: sh`apt-get -s -o Debug::NoLocking=1 --with-new-pkgs upgrade 2>/dev/null`,
	dnf: sh`dnf -q check-update 2>/dev/null; true`,
	pacman: sh`if command -v checkupdates >/dev/null 2>&1; then checkupdates 2>/dev/null; else pacman -Qu; fi; true`,
	apk: sh`apk list -u 2>/dev/null; true`,
	zypper: sh`zypper -q --no-refresh list-updates 2>/dev/null; true`,
};

export const applyUpdatesCmd: Record<PackageManager, Cmd> = {
	apt: sh`export DEBIAN_FRONTEND=noninteractive; apt-get update && apt-get -y -o Dpkg::Use-Pty=0 --with-new-pkgs -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade`,
	dnf: sh`dnf -y upgrade`,
	pacman: sh`pacman -Syu --noconfirm`,
	apk: sh`apk update && apk upgrade`,
	zypper: sh`zypper -n refresh && zypper -n update`,
};

const arches = new Set(['x86_64', 'aarch64', 'noarch', 'i686', 'ppc64le', 's390x', 'armv7hl', 'riscv64']);
/** "apk-tools-2.14.13-r0" is a name, a version and a release. */
const splitApk = (id: string) => {
	const at = id.lastIndexOf('-', id.lastIndexOf('-') - 1);
	return [id.slice(0, at), id.slice(at + 1)] as const;
};

export function parseUpdates(pkg: PackageManager, text: string): Update[] {
	const out: Update[] = [];
	const add = (name?: string, from?: string | null, to?: string) => name && to && out.push({ name, from: from ?? null, to });
	for (const line of text.split('\n')) {
		if (pkg === 'apt') {
			const m = /^Inst (\S+)(?: \[([^\]]+)\])? \((\S+)/.exec(line);
			if (m) add(m[1], m[2], m[3]);
		} else if (pkg === 'dnf') {
			if (/^obsoleting packages/i.test(line)) break;
			const f = line.trim().split(/\s+/);
			const dot = f[0]!.lastIndexOf('.');
			if (f.length === 3 && dot > 0 && arches.has(f[0]!.slice(dot + 1))) add(f[0]!.slice(0, dot), null, f[1]);
		} else if (pkg === 'pacman') {
			const m = /^(\S+) (\S+) -> (\S+)$/.exec(line);
			if (m) add(m[1], m[2], m[3]);
		} else if (pkg === 'apk') {
			const mark = '[upgradable from: ';
			const from = line.indexOf(mark);
			if (from < 0) continue;
			const [name, to] = splitApk(line.slice(0, line.indexOf(' ')));
			add(name, splitApk(line.slice(from + mark.length, line.lastIndexOf(']')))[1], to);
		} else {
			const f = line.split('|').map((s) => s.trim());
			if (f.length >= 6 && f[2] !== 'Name') add(f[2], f[3], f[4]);
		}
	}
	return out;
}

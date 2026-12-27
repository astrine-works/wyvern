import type { Firewall, Listener } from '../../shared/api.ts';
import { sh } from '../ssh/sh.ts';

export const listenersCmd = sh`if command -v ss >/dev/null 2>&1; then ss -H -tulnp; else netstat -tulnp 2>/dev/null; fi`;

const split = (addr: string) => {
	const at = addr.lastIndexOf(':');
	return { address: addr.slice(0, at).replace(/^\[(.*)\]$/, '$1').replace(/^::ffff:/, ''), port: Number(addr.slice(at + 1)) };
};

/** Accepts `ss -H -tulnp` and both net-tools and busybox `netstat -tulnp`. */
export function parseListeners(text: string): Listener[] {
	const out = new Map<string, Listener>();
	for (const line of text.split('\n')) {
		const f = line.trim().split(/\s+/);
		const proto = f[0]?.replace(/6$/, '');
		if (proto !== 'tcp' && proto !== 'udp') continue;
		const isSs = /^[A-Z]/.test(f[1] ?? '');
		const local = split(f[isSs ? 4 : 3] ?? '');
		if (!local.port) continue;
		let process: string | null = null;
		let pid: number | null = null;
		if (isSs) {
			const m = /\(\("([^"]*)",pid=(\d+)/.exec(line);
			if (m) [process, pid] = [m[1]!, Number(m[2])];
		} else {
			const m = /^(\d+)\/([^:]+)/.exec(f.find((w) => /^\d+\//.test(w)) ?? '');
			if (m) [process, pid] = [m[2]!, Number(m[1])];
		}
		const l = { proto, ...local, process, pid };
		out.set(`${proto} ${l.address} ${l.port}`, l);
	}
	return [...out.values()].sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto) || a.address.localeCompare(b.address));
}

export function parseUfw(text: string): Firewall {
	const rules: Firewall['rules'] = [];
	for (const line of text.split('\n')) {
		const n = /^\[ *(\d+)\] /.exec(line);
		if (!n) continue;
		const [to, action, from] = line.slice(n[0].length).trim().split(/\s{2,}/); // a comment may follow
		if (to && action && from) rules.push({ n: Number(n[1]), to, action, from });
	}
	return { active: /^Status: active/m.test(text), rules };
}

import type { Disk, Sample } from '../../shared/api.ts';

export interface Counters {
	ts: number;
	total: number;
	idle: number;
	rx: number;
	tx: number;
}

/** Splits output on lines that start with "@name". */
export function sections(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const block of text.split(/^@/m).slice(1)) {
		const nl = block.indexOf('\n');
		if (nl > 0) out[block.slice(0, nl)] = block.slice(nl + 1);
	}
	return out;
}

const pseudo = /^(tmpfs|devtmpfs|overlay|shm|none|udev|efivarfs|squashfs|run|dev|cgroup\w*|\/dev\/loop\d+)$/;
// these see the same bytes as the interface under them
const virtual = /^(lo|veth.*|br-.*|docker.*|virbr.*|vnet.*|tap.*|tun.*|wg.*|tailscale.*|cni.*|flannel.*|cali.*|bond.*)$/;

const MAX_DISKS = 64;

/**
 * Split into words rather than matched with one expression: the text comes from a server that
 * may be hostile, and a backtracking pattern on a long line would stall the whole panel.
 */
export function parseDf(text: string): Disk[] {
	const seen = new Set<string>();
	const disks: Disk[] = [];
	for (const line of text.split('\n')) {
		if (line.length > 4096) continue;
		const f = line.trim().split(/\s+/);
		// device, total, used, available, capacity, mount: names on both ends may contain spaces
		const at = f.findIndex((w, i) => i >= 4 && /^\d+%$/.test(w) && f[i + 1]?.startsWith('/'));
		if (at < 0) continue;
		const [total, used] = [Number(f[at - 3]), Number(f[at - 2])];
		const device = f.slice(0, at - 3).join(' ');
		const mount = f.slice(at + 1).join(' ');
		if (mount !== '/' && (pseudo.test(device) || /^\/etc\/(hosts|hostname|resolv\.conf)$/.test(mount) || mount.startsWith('/boot/efi'))) continue;
		const pct = Number.parseInt(f[at]!, 10);
		// enough digits make a number infinite, which no JSON can carry
		if (!(total > 0) || !(used >= 0) || !Number.isFinite(total * 1024) || !Number.isFinite(used * 1024) || pct > 100 || seen.has(device)) continue;
		seen.add(device);
		disks.push({ device, mount, total: total * 1024, used: used * 1024, pct });
		if (disks.length === MAX_DISKS) break;
	}
	return disks;
}

export function parseSample(text: string, ts: number, rtt: number, prev: Counters | null): { sample: Sample; counters: Counters } | null {
	const s = sections(text);
	if (!s.stat || !s.mem || !s.load || !s.up || !s.net) return null;

	const cpu = s.stat.trim().split(/\s+/).slice(1, 9).map(Number);
	const total = cpu.reduce((a, b) => a + b, 0);
	const idle = (cpu[3] ?? 0) + (cpu[4] ?? 0);

	const mem = new Map([...s.mem.matchAll(/^(\w+):\s+(\d+)/gm)].map((m) => [m[1]!, Number(m[2]) * 1024]));
	const memTotal = mem.get('MemTotal') ?? 0;
	const available = mem.get('MemAvailable') ?? (mem.get('MemFree') ?? 0) + (mem.get('Buffers') ?? 0) + (mem.get('Cached') ?? 0);
	const memUsed = memTotal - available;
	const swapTotal = mem.get('SwapTotal') ?? 0;
	const swapUsed = swapTotal - (mem.get('SwapFree') ?? 0);

	let rx = 0;
	let tx = 0;
	for (const line of s.net.split('\n')) {
		const colon = line.indexOf(':');
		if (colon < 0 || line.length > 4096 || virtual.test(line.slice(0, colon).trim())) continue;
		const f = line.slice(colon + 1).trim().split(/\s+/);
		rx += Number(f[0]);
		tx += Number(f[8]);
	}

	const disks = parseDf(s.df ?? '');
	const load = s.load.trim().split(' ').slice(0, 3).map(Number) as [number, number, number];
	const uptime = Number(s.up.split(' ')[0]);
	// NaN would reach the database and the browser, and neither expects it
	if (load.length !== 3 || ![...load, uptime, total, idle, memTotal, memUsed, swapTotal, swapUsed, rx, tx].every(Number.isFinite)) return null;
	const counters = { ts, total, idle, rx, tx };
	const dt = prev ? (ts - prev.ts) / 1000 : 0;
	const ticks = prev ? total - prev.total : 0;
	const rate = (now: number, then: number) => (dt > 0 && now >= then ? (now - then) / dt : null);
	return {
		counters,
		sample: {
			ts,
			rtt,
			cpu: prev && ticks > 0 ? Math.min(100, Math.max(0, 100 * (1 - (idle - prev.idle) / ticks))) : null,
			mem: memTotal ? (100 * memUsed) / memTotal : 0,
			memUsed,
			memTotal,
			swapTotal,
			swapUsed,
			disk: disks.reduce((a, d) => Math.max(a, d.pct), 0),
			disks,
			load,
			rx: prev ? rate(rx, prev.rx) : null,
			tx: prev ? rate(tx, prev.tx) : null,
			uptime,
		},
	};
}

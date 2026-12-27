import type { Process } from '../../shared/api.ts';
import { type Cmd, sh } from '../ssh/sh.ts';
import { sections } from './metrics.ts';

/** Numbers come from /proc, which is the same everywhere; ps only supplies names. */
export const processesCmd = (procps: boolean): Cmd => sh`echo @page; getconf PAGESIZE 2>/dev/null || echo 4096
echo @up; cat /proc/uptime
echo @stat; cat /proc/[0-9]*/stat 2>/dev/null
echo @ps; ${procps ? sh`ps -ww -eo pid=,user:32=,args=` : sh`ps -o pid,user,args`}`;

export interface ProcessTimes {
	uptime: number;
	ticks: Map<string, number>;
}

const HZ = 100; // USER_HZ, fixed for every Linux userland

const complete = (r: string) => r.slice(r.lastIndexOf(')') + 2).split(' ').length >= 22;
/** A process may put newlines in its name. At 15 characters it cannot imitate a whole record. */
function* records(text: string) {
	let open = '';
	for (const line of text.split('\n')) {
		if (/^\d+ \(/.test(line) && complete(line)) {
			yield line;
			open = '';
			continue;
		}
		open = open && open.length < 1000 ? `${open}\n${line}` : line;
		if (/^\d+ \(/.test(open) && complete(open)) {
			yield open;
			open = '';
		}
	}
}

export function parseProcesses(text: string, prev: ProcessTimes | null): { list: Process[]; times: ProcessTimes } {
	// a process may be named "\n@ps\n", so the last marker is the real one
	const at = text.lastIndexOf('\n@ps\n');
	const s = sections(text.slice(0, at + 1));
	const names = new Map<number, { user: string; command: string }>();
	for (const line of text.slice(at + 5).split('\n')) {
		const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
		if (m) names.set(Number(m[1]), { user: m[2]!, command: m[3]! });
	}
	const page = Number(s.page) || 4096;
	const uptime = Number((s.up ?? '').split(' ')[0]);
	const elapsed = prev ? uptime - prev.uptime : 0;
	const ticks = new Map<string, number>();
	const list: Process[] = [];
	for (const line of records(text.slice(text.indexOf('\n@stat\n') + 7, at))) {
		const close = line.lastIndexOf(')');
		const pid = Number.parseInt(line, 10);
		const f = line.slice(close + 2).split(' ');
		if (close < 0 || !pid || f.length < 22) continue;
		const used = Number(f[11]) + Number(f[12]);
		const key = `${pid}:${f[19]}`;
		ticks.set(key, used);
		const name = names.get(pid);
		if (!name) continue; // started or ended between the two readings
		const before = prev?.ticks.get(key);
		list.push({
			pid,
			ppid: Number(f[1]),
			user: name.user,
			state: f[0]!,
			nice: Number(f[16]),
			cpu: before !== undefined && elapsed > 0 ? Math.max(0, ((used - before) / HZ / elapsed) * 100) : null,
			rss: Number(f[21]) * page,
			started: Number(f[19]),
			command: name.command,
		});
	}
	return { list, times: { uptime, ticks } };
}

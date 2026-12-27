import type { Process, Signal } from '../../shared/api.ts';
import { ApiError } from '../errors.ts';
import { type ProcessTimes, parseProcesses, processesCmd } from '../parse/processes.ts';
import type { Host } from '../ssh/host.ts';
import { type Cmd, sh } from '../ssh/sh.ts';

const last = new WeakMap<Host, ProcessTimes>();

export async function listProcesses(h: Host): Promise<Process[]> {
	await h.ready();
	const text = await h.ok(sh`${processesCmd(h.caps?.procps ?? false)}; true`);
	const { list, times } = parseProcesses(text, last.get(h) ?? null);
	last.set(h, times);
	return list;
}

/** The start time is compared on the server, so a reused PID is never touched. */
const same = (pid: number, started: number) => sh`[ "$(tr '\n' ' ' 2>/dev/null <${`/proc/${pid}/stat`} | sed 's/.*) //' | cut -d' ' -f20)" = ${started} ]`;

async function onProcess(h: Host, pid: number, started: number, user: string, cmd: Cmd, needsRoot = false) {
	if (pid < 2) throw new ApiError('forbidden', 'PID 1 keeps the server running. Reboot from the System tab instead.');
	const r = await h.run(sh`if ${same(pid, started)}; then ${cmd}; else exit 99; fi`, { sudo: needsRoot || user !== h.target.user });
	if (r.code === 99) throw new ApiError('not-found', `Process ${pid} has already ended.`);
	if (r.code !== 0) throw new ApiError('remote', r.err.trim() || `Exit code ${r.code}`);
}

export const signalProcess = (h: Host, p: { pid: number; started: number; user: string }, signal: Signal) =>
	onProcess(h, p.pid, p.started, p.user, sh`kill -s ${signal} ${p.pid}`);

export const reniceProcess = (h: Host, p: { pid: number; started: number; user: string }, from: number, to: number) =>
	onProcess(h, p.pid, p.started, p.user, sh`renice ${to} -p ${p.pid} >/dev/null`, to < from);

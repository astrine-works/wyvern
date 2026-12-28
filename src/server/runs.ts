import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { ClientChannel } from 'ssh2';
import type { PanelEvent, Run, RunTarget } from '../shared/api.ts';
import { each } from '../shared/each.ts';
import { ApiError, toApiError } from './errors.ts';
import type { Engine } from './ssh/engine.ts';
import { type Host, hangUp } from './ssh/host.ts';
import { type Cmd, untilStdinCloses } from './ssh/sh.ts';

const PARALLEL = 20;
const KEEP = 50;
const MAX_OUTPUT = 512 * 1024;
const BATCH = 50;

interface Entry {
	run: Run;
	channels: Map<number, ClientChannel>;
	cancelled: boolean;
	/** Sends the output of each running target that is still waiting to go out. */
	unsent: Map<number, () => void>;
}

interface Job {
	title: string;
	kind?: Run['kind'];
	script: string;
	sudo: boolean;
	hosts: Host[];
	cmd: (h: Host) => Cmd;
	/** A script for `runInput`, kept off the command line. */
	input?: string | undefined;
	/** Leave the locale as the user has it on the server. */
	locale: boolean;
	finished?: (h: Host, target: RunTarget) => void;
}

/** One command on one or many servers, with live output per server. */
export class Runs {
	readonly #runs = new Map<string, Entry>();
	readonly #emit: (e: PanelEvent) => void;
	readonly #engine: Engine;
	constructor(engine: Engine, emit: (e: PanelEvent) => void) {
		this.#engine = engine;
		this.#emit = emit;
	}

	/** Output is left out of the list; fetch one run to read it. */
	list(): Run[] {
		return [...this.#runs.values()].map(({ run }) => ({ ...run, targets: run.targets.map((t) => ({ ...t, output: '' })) })).reverse();
	}
	get(id: string): Run {
		const { run, unsent } = this.#entry(id);
		// first, or a browser would add to this answer what is in it already
		for (const send of unsent.values()) send();
		return run;
	}
	#entry(id: string) {
		const r = this.#runs.get(id);
		if (!r) throw new ApiError('not-found', 'That run is no longer kept.');
		return r;
	}

	hosts(ids: number[]): Host[] {
		return [...new Set(ids)].map((id) => this.#engine.get(id));
	}

	start(job: Job): Run {
		const run: Run = {
			id: randomUUID(),
			title: job.title,
			kind: job.kind ?? 'other',
			script: job.script,
			sudo: job.sudo,
			started: Date.now(),
			finished: null,
			targets: job.hosts.map((h) => ({ serverId: h.id, name: h.target.name, status: 'queued', code: null, output: '', truncated: false, error: null, ms: null })),
		};
		const entry: Entry = { run, channels: new Map(), cancelled: false, unsent: new Map() };
		this.#runs.set(run.id, entry);
		for (const [id, r] of this.#runs) {
			if (this.#runs.size <= KEEP) break;
			if (r.run.finished) this.#runs.delete(id);
		}
		const queue = job.hosts.map((h, i) => ({ h, t: run.targets[i]!, release: job.sudo ? h.holdSudo() : null }));
		void each(queue, PARALLEL, ({ h, t, release }) => this.#one(job, entry, h, t).finally(release)).then(() => {
			run.finished = Date.now();
			for (const t of run.targets) this.#tell(run, t);
		});
		return run;
	}

	#tell(run: Run, { output: _, ...target }: RunTarget) {
		this.#emit({ type: 'run', id: run.id, finished: run.finished, target });
	}

	async #one(job: Job, entry: Entry, h: Host, t: RunTarget) {
		const { run } = entry;
		const began = Date.now();
		try {
			if (entry.cancelled) {
				t.status = 'cancelled';
				return;
			}
			t.status = 'running';
			this.#tell(run, t);
			const input = Buffer.from(job.input ?? '');
			const ch = await h.spawn(untilStdinCloses(job.cmd(h), input.length), { sudo: job.sudo, locale: job.locale });
			entry.channels.set(h.id, ch);
			if (input.length) ch.write(input);
			if (entry.cancelled) hangUp(ch);
			const decoder = new StringDecoder('utf8');
			// a script can write many tiny pieces, and each message costs every open tab some work
			let waiting = '';
			let timer: NodeJS.Timeout | undefined;
			const send = () => {
				clearTimeout(timer);
				timer = undefined;
				if (!waiting) return;
				this.#emit({ type: 'run-output', id: run.id, serverId: h.id, chunk: waiting });
				waiting = '';
			};
			entry.unsent.set(h.id, send);
			const add = (d: Buffer) => {
				const room = MAX_OUTPUT - t.output.length;
				if (room <= 0) {
					t.truncated = true; // keep reading, so the script is not blocked on a full pipe
					return;
				}
				const chunk = decoder.write(d).slice(0, room);
				t.output += chunk;
				waiting += chunk;
				timer ??= setTimeout(send, BATCH);
			};
			await new Promise<void>((resolve) => {
				ch.on('data', add);
				ch.stderr.on('data', add);
				ch.stderr.resume();
				ch.on('error', () => {});
				ch.on('close', (code?: number | null, signal?: string) => {
					t.code = code ?? null;
					if (code === null) t.error = `Stopped by ${signal ?? 'a signal'}`;
					else if (code === undefined && !entry.cancelled) t.error = 'The connection was lost, which stops the script.';
					send();
					resolve();
				});
			});
			t.status = entry.cancelled ? 'cancelled' : t.code === 0 ? 'done' : 'failed';
		} catch (e) {
			const err = toApiError(e);
			t.status = err.code === 'sudo-required' ? 'needs-sudo' : 'failed';
			t.error = err.message;
		} finally {
			entry.channels.delete(h.id);
			entry.unsent.delete(h.id);
			t.ms = Date.now() - began;
			this.#tell(run, t);
			job.finished?.(h, t);
		}
	}

	/** Hangs up, which ends the script. */
	cancel(id: string) {
		const entry = this.#entry(id);
		entry.cancelled = true;
		for (const ch of entry.channels.values()) hangUp(ch);
	}
}

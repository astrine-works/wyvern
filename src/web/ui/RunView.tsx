import { Ban, CircleAlert, CircleCheck, CircleDashed, KeyRound, LoaderCircle } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { Run, RunStatus, RunTarget } from '../../shared/api.ts';
import { api, attempt } from '../lib/api.ts';
import { onEvent, useStore } from '../lib/store.ts';
import { askSudo } from './dialogs.tsx';
import { Spinner, Swap } from './ui.tsx';

const looks: Record<RunStatus, { icon: typeof Ban; tone: string; label: string }> = {
	queued: { icon: CircleDashed, tone: 'text-muted', label: 'Waiting' },
	running: { icon: LoaderCircle, tone: 'text-muted', label: 'Running' },
	done: { icon: CircleCheck, tone: 'text-ok', label: 'Done' },
	failed: { icon: CircleAlert, tone: 'text-crit', label: 'Failed' },
	'needs-sudo': { icon: KeyRound, tone: 'text-warn', label: 'Needs the sudo password' },
	cancelled: { icon: Ban, tone: 'text-muted', label: 'Cancelled' },
};

const missed = (t: RunTarget) => t.status === 'failed' || t.status === 'needs-sudo';

/** Follows one run. `again` says how to repeat it on the given servers, if it can be. */
export function RunView({ id, compact, finished, again }: { id: string; compact?: boolean; finished?: () => void; again?: (run: Run) => ((serverIds: number[]) => void) | undefined }) {
	const [run, setRun] = useState<Run | null>(null);
	const live = useStore((s) => s.live);
	const done = useRef(finished);
	done.current = finished;
	const rerun = useRef<(serverIds: number[]) => void>(undefined);
	const retry = useCallback((serverId: number) => rerun.current?.([serverId]), []);
	useEffect(() => {
		let current = true;
		// output of many servers arrives in small pieces, and drawing each one would lay out all of it again
		let queued = new Map<number, string>();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const flush = () => {
			timer = undefined;
			const add = queued;
			queued = new Map();
			setRun((r) => r && { ...r, targets: r.targets.map((t) => (add.has(t.serverId) ? { ...t, output: t.output + add.get(t.serverId) } : t)) });
		};
		const load = async () => {
			const r = await attempt(() => api.get<Run>(`/runs/${id}`));
			if (!current || !r) return;
			queued.clear(); // the stored run has these already
			setRun(r);
		};
		const patch = (target: Omit<RunTarget, 'output'>) =>
			setRun((r) => r && { ...r, targets: r.targets.map((t) => (t.serverId === target.serverId ? { ...t, ...target } : t)) });
		const off = onEvent((e) => {
			if (e.type === 'run' && e.id === id) {
				patch(e.target);
				if (e.finished) {
					void load(); // chunks sent while the first load was under way are only in the stored run
					done.current?.();
				}
			} else if (e.type === 'run-output' && e.id === id) {
				queued.set(e.serverId, (queued.get(e.serverId) ?? '') + e.chunk);
				timer ??= setTimeout(flush, 100);
			}
		});
		void load();
		return () => {
			current = false;
			clearTimeout(timer);
			off();
		};
	}, [id, live]);
	if (!run) return <Spinner />;
	const ok = run.targets.filter((t) => t.status === 'done').length;
	const failed = run.targets.filter(missed);
	const repeat = again?.(run);
	rerun.current = repeat;
	// once nothing moves any more, what went wrong comes first
	const targets = run.finished ? run.targets.toSorted((a, b) => Number(missed(b)) - Number(missed(a))) : run.targets;
	return (
		<div>
			{!compact && (
				<div className="flex items-center gap-3 border-b border-line px-3 py-2">
					<span className="min-w-0 truncate font-medium">{run.title}</span>
					<span className="shrink-0 text-muted">
						{ok} of {run.targets.length} done
					</span>
					{run.finished && failed.length > 1 && repeat && (
						<button type="button" className="btn ml-auto" onClick={() => repeat(failed.map((t) => t.serverId))}>
							Run again on the {failed.length} that failed
						</button>
					)}
					{!run.finished && (
						<button type="button" className="btn ml-auto" onClick={() => attempt(() => api.post(`/runs/${id}/cancel`))}>
							Cancel
						</button>
					)}
				</div>
			)}
			{targets.map((t) => (
				<Target key={t.serverId} target={t} open={compact || run.targets.length <= 3 || (t.status === 'failed' && failed.length <= 5)} again={repeat && retry} />
			))}
		</div>
	);
}

const Target = memo(function Target({ target: t, open, again }: { target: RunTarget; open: boolean; again?: (serverId: number) => void }) {
	const { icon: Icon, tone, label } = looks[t.status];
	const box = useRef<HTMLPreElement>(null);
	useEffect(() => {
		if (box.current) box.current.scrollTop = box.current.scrollHeight;
	}, [t.output]);
	return (
		<details open={open} className="border-b border-line last:border-b-0">
			<summary className="flex h-9 items-center gap-2 px-3 hover:bg-raised">
				<Icon size={14} className={`${tone} ${t.status === 'running' ? 'animate-spin' : ''}`} aria-hidden />
				<span className="font-medium">{t.name}</span>
				<span className={tone}>
					<Swap>{label}</Swap>
				</span>
				{t.code !== null && t.code !== 0 && <span className="text-muted">exit code {t.code}</span>}
				{t.ms !== null && <span className="ml-auto text-xs text-muted">{(t.ms / 1000).toFixed(1)} s</span>}
			</summary>
			{(t.output || t.error) && (
				<div className="px-3 pb-3">
					{t.error && <p className="mb-2 text-muted">{t.error}</p>}
					{t.status === 'needs-sudo' && again && (
						<button type="button" className="btn mb-2" onClick={() => attempt(async () => (await askSudo(t.serverId)) && again(t.serverId))}>
							Enter password and run
						</button>
					)}
					{t.output && (
						<pre ref={box} className="max-h-90 overflow-auto rounded-md border border-line bg-bg p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
							{t.output}
						</pre>
					)}
					{t.truncated && <p className="mt-1 text-muted">Output after the first 512 KB is not shown.</p>}
				</div>
			)}
		</details>
	);
});

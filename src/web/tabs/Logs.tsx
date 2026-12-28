import { Pause, Play } from 'lucide-react';
import { type FormEvent, memo, useEffect, useRef, useState } from 'react';
import type { ServerView, StreamControl, StreamStatus } from '../../shared/api.ts';
import { Failure } from '../lib/api.ts';
import { navigate, useLocation } from '../lib/router.tsx';
import { wsUrl } from '../lib/store.ts';
import { SearchInput } from '../ui/inputs.tsx';
import { Empty, Problem, Spinner, Swap, Tabs } from '../ui/ui.tsx';

const KEEP = 5_000;
const SHOW = 2_000;
const LONGEST = 65_536;
interface Line {
	id: number;
	text: string;
}
// logs are shown as text; colors and cursor codes would only be noise
const ansi = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

export function Logs({ server: s }: { server: ServerView }) {
	const { searchParams: q } = useLocation();
	const container = q.get('container');
	const path = q.get('path');
	const journal = s.caps?.journal !== null && s.caps?.journal !== undefined;
	const kind = container ? 'container' : path !== null || !journal ? 'file' : 'journal';
	const go = (params: Record<string, string>) => navigate(`/servers/${s.id}/logs?${new URLSearchParams(params)}`);
	const submit = (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const d = new FormData(e.currentTarget);
		if (kind === 'file') go({ path: String(d.get('path')), ...(d.get('sudo') ? { sudo: '1' } : {}) });
		else {
			const unit = String(d.get('unit')).trim();
			go(unit ? { unit: /\.\w+$/.test(unit) ? unit : `${unit}.service` } : {});
		}
	};
	const stream = new URLSearchParams(q);
	stream.delete('name');
	const ready = kind !== 'file' || !!path;
	return (
		<div className="flex h-full flex-col">
			<form key={`${kind} ${q}`} onSubmit={submit} className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
				{kind === 'container' ? (
					<>
						<span className="font-medium">{q.get('name') ?? container!.slice(0, 12)}</span>
						<button type="button" className="btn btn-ghost" onClick={() => go({})}>
							Other logs
						</button>
					</>
				) : (
					<>
						{journal && <Tabs label="Source" value={kind} onChange={(k) => go(k === 'file' ? { path: '' } : {})} options={[['journal', 'Journal'], ['file', 'File']]} />}
						{kind === 'journal' ? (
							<input name="unit" className="input max-w-60" placeholder="All units" aria-label="Unit" defaultValue={q.get('unit') ?? ''} />
						) : (
							<>
								<input name="path" className="input max-w-80" placeholder="/var/log/nginx/access.log" aria-label="Path" defaultValue={path ?? ''} pattern="/.*" required />
								{s.caps?.sudo !== 'none' && s.caps?.sudo !== 'root' && (
									<label className="flex items-center gap-2 text-muted">
										<input type="checkbox" name="sudo" defaultChecked={q.get('sudo') === '1'} /> As root
									</label>
								)}
							</>
						)}
						<button type="submit" className="btn">
							Follow
						</button>
					</>
				)}
			</form>
			{ready ? <Stream key={stream.toString()} server={s} query={stream.toString()} /> : <Empty>Enter the path of a log file</Empty>}
		</div>
	);
}

function Stream({ server: s, query }: { server: ServerView; query: string }) {
	const [lines, setLines] = useState<Line[] | null>(null);
	const [filter, setFilter] = useState('');
	const [paused, setPaused] = useState(false);
	const [error, setError] = useState<Failure | null>(null);
	const [ended, setEnded] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const box = useRef<HTMLDivElement>(null);
	const stick = useRef(true);
	const socket = useRef<WebSocket>(null);

	useEffect(() => {
		setLines(null);
		setError(null);
		setEnded(false);
		setPaused(false);
		const ws = new WebSocket(wsUrl(`/ws/servers/${s.id}/logs?${query}`));
		ws.binaryType = 'arraybuffer';
		socket.current = ws;
		const decoder = new TextDecoder();
		let rest = '';
		let id = 0;
		let queue: Line[] = [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const flush = () => {
			timer = undefined;
			if (document.hidden) return; // the queue holds as much as is ever kept, so nothing is lost
			const add = queue;
			queue = [];
			setLines((old) => [...(old ?? []), ...add].slice(-KEEP));
		};
		const shown = () => {
			if (!document.hidden && queue.length) timer ??= setTimeout(flush);
		};
		document.addEventListener('visibilitychange', shown);
		ws.onmessage = (e) => {
			if (typeof e.data === 'string') {
				const m = JSON.parse(e.data) as StreamStatus;
				if (m.type === 'error') setError(new Failure(m.error, m.message));
				else if (m.type === 'exit') setEnded(true);
				else setLines((old) => old ?? []);
				return;
			}
			const parts = (rest + decoder.decode(e.data as ArrayBuffer, { stream: true })).split('\n');
			rest = parts.pop()!;
			// without this, a file with no line breaks would grow and be split again with every message
			if (rest.length > LONGEST) {
				parts.push(rest);
				rest = '';
			}
			for (const text of parts) queue.push({ id: id++, text: text.replace(ansi, '').replace(/\r$/, '') });
			if (queue.length > KEEP) queue = queue.slice(-KEEP);
			timer ??= setTimeout(flush, 150);
		};
		ws.onclose = () => setEnded(true);
		return () => {
			clearTimeout(timer);
			document.removeEventListener('visibilitychange', shown);
			ws.onclose = null;
			ws.close();
		};
	}, [s.id, query, attempt]);
	useEffect(() => {
		if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
	}, [lines, filter]);

	if (error) return <Problem error={error} serverId={s.id} retry={() => setAttempt((n) => n + 1)} />;
	if (!lines) return ended ? <Problem error={new Failure('offline', 'The connection was closed.')} retry={() => setAttempt((n) => n + 1)} /> : <Spinner />;
	const needle = filter.toLowerCase();
	const found = needle ? lines.filter((l) => l.text.toLowerCase().includes(needle)) : lines;
	return (
		<>
			<div className="flex items-center gap-2 border-b border-line px-3 py-2">
				<SearchInput label="Filter lines" className="max-w-60" value={filter} onChange={setFilter} />
				{needle && <span className="text-muted">{found.length} of {lines.length}</span>}
				<div className="ml-auto flex items-center gap-2">
					{ended ? (
						<button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
							Ended. Follow again
						</button>
					) : (
						<button
							type="button"
							className="btn"
							aria-pressed={paused}
							onClick={() => {
								socket.current?.send(JSON.stringify({ type: 'pause', paused: !paused } satisfies StreamControl));
								setPaused(!paused);
							}}
						>
							{paused ? <Play size={12} /> : <Pause size={12} />} <Swap>{paused ? 'Resume' : 'Pause'}</Swap>
						</button>
					)}
					<button type="button" className="btn btn-ghost" onClick={() => setLines([])}>
						Clear
					</button>
				</div>
			</div>
			<div
				ref={box}
				role="log"
				aria-live="off"
				tabIndex={0}
				className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs leading-[18px]"
				onScroll={(e) => {
					const t = e.currentTarget;
					stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
				}}
			>
				{found.slice(-SHOW).map((l) => (
					<Row key={l.id} text={l.text} />
				))}
				{!found.length && <p className="text-muted">{needle ? 'No line matches' : 'Nothing logged yet'}</p>}
			</div>
		</>
	);
}
const Row = memo(({ text }: { text: string }) => <div className="break-words whitespace-pre-wrap hover:bg-surface">{text || ' '}</div>);

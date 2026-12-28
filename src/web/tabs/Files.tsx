import { Download, File, FilePlus, Folder, FolderPlus, FolderSymlink, FileSymlink, Pencil, RotateCw, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { type DragEvent, lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { FileEntry, Listing, ServerView } from '../../shared/api.ts';
import { api, attempt, Failure, recover, useLoad } from '../lib/api.ts';
import { bytes, join, parent, permissions, plural, shortDate } from '../lib/format.ts';
import { Link, navigate, useLocation } from '../lib/router.tsx';
import { confirm, DialogForm, Field, prompt, showDialog, toast } from '../ui/dialogs.tsx';
import { Empty, Loader, rowKeys, Spinner } from '../ui/ui.tsx';

const Editor = lazy(() => import('./Editor.tsx'));
/** A folder can hold thousands of files. This many rows are drawn at once, more when the end comes into view. */
const STEP = 300;

const isDir = (e: FileEntry) => (e.target ?? e.kind) === 'dir';
const checkName = (name: string) => {
	if (!name || name === '.' || name === '..' || name.includes('/')) throw new Error('A name cannot be empty or contain a slash.');
	return name;
};

export function Files({ server: s }: { server: ServerView }) {
	const { searchParams: q } = useLocation();
	const path = q.get('path');
	const edit = q.get('edit');
	const sudo = q.get('sudo') === '1';
	const base = `/servers/${s.id}/files`;
	const to = (p: string, extra: Record<string, string> = {}) => `${base}?${new URLSearchParams({ path: p, ...(sudo ? { sudo: '1' } : {}), ...extra })}`;
	useEffect(() => {
		if (!path) void attempt(() => api.get<{ path: string }>(`/servers/${s.id}/home`)).then((h) => navigate(to(h?.path ?? '/'), { replace: true }));
	}, [path]);
	if (!path) return <Spinner />;
	if (edit) {
		return (
			<Suspense fallback={<Spinner />}>
				<Editor key={edit} server={s} path={edit} sudo={sudo} isNew={q.get('new') === '1'} created={() => navigate(to(path, { edit }), { replace: true })} close={() => navigate(to(path))} />
			</Suspense>
		);
	}
	return <Browser key={`${path} ${sudo}`} server={s} path={path} sudo={sudo} to={to} />;
}

interface Transfer {
	name: string;
	done: number;
	size: number;
}

function Browser({ server: s, path, sudo, to }: { server: ServerView; path: string; sudo: boolean; to: (p: string, extra?: Record<string, string>) => string }) {
	const root = `/servers/${s.id}`;
	const flags = sudo ? '&sudo=1' : '';
	const load = useLoad<Listing>(`${root}/files?path=${encodeURIComponent(path)}${flags}`);
	const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
	const [transfer, setTransfer] = useState<Transfer | null>(null);
	const [over, setOver] = useState(false);
	const picker = useRef<HTMLInputElement>(null);
	// as root, links in the path are resolved once and then left alone, see enter() in the panel
	const real = load.data?.path;
	useEffect(() => {
		if (real && real !== path) navigate(to(real), { replace: true });
	}, [real]);
	const canSudo = s.caps?.sudo === 'nopasswd' || s.caps?.sudo === 'password';

	const change = async (fn: () => Promise<unknown>, done?: string) => {
		await attempt(fn, done);
		void load.reload();
	};
	const op = (name: string, body: object) => api.post(`${root}/files/${name}`, { ...body, sudo });

	const newFolder = async () => {
		const name = await prompt({ title: 'New folder', label: 'Name', action: 'Create' });
		if (name) await change(() => op('mkdir', { path: join(path, checkName(name)) }));
	};
	const newFile = async () => {
		const name = await prompt({ title: 'New file', label: 'Name', action: 'Open' });
		if (name) await attempt(async () => navigate(to(path, { edit: join(path, checkName(name)), new: '1' })));
	};
	const remove = async (names: string[]) => {
		const what = names.length === 1 ? names[0]! : plural(names.length, 'item');
		const sure = await confirm({ title: `Delete ${what}?`, body: 'Folders are deleted with everything in them. This cannot be undone.', action: 'Delete', danger: true });
		if (!sure) return;
		await change(() => op('delete', { paths: names.map((n) => join(path, n)) }), `Deleted ${what}`);
		setChosen(new Set());
	};
	const edit = (e: FileEntry) =>
		showDialog((close) => (
			<DialogForm
				title={e.name}
				submit="Save"
				onCancel={() => close()}
				onSubmit={async (d) => {
					const name = checkName(String(d.get('name')));
					const mode = String(d.get('mode') ?? '');
					if (d.has('mode') && !/^[0-7]{3,4}$/.test(mode)) throw new Error('Mode is three or four octal digits, such as 644.');
					if (d.has('mode') && Number.parseInt(mode, 8) !== e.mode) await op('chmod', { path: join(path, e.name), mode: Number.parseInt(mode, 8) });
					if (name !== e.name) await op('rename', { from: join(path, e.name), to: join(path, name) });
					close();
					void load.reload();
				}}
			>
				<Field label="Name">
					<input name="name" className="input" defaultValue={e.name} required autoFocus />
				</Field>
				{e.kind !== 'link' && (
					<Field label="Mode" hint={`Now ${permissions(e.mode)}, owned by ${e.owner}:${e.group}`}>
						<input name="mode" className="input font-mono" defaultValue={e.mode.toString(8).padStart(3, '0')} required />
					</Field>
				)}
			</DialogForm>
		));

	const upload = async (files: File[]) => {
		const taken = new Set(load.data?.entries.map((e) => e.name));
		for (const file of files) {
			let overwrite = false;
			if (taken.has(file.name)) {
				overwrite = await confirm({ title: `Replace ${file.name}?`, body: 'The file on the server gets the new content and keeps its owner and mode.', action: 'Replace', danger: true });
				if (!overwrite) continue;
			}
			const url = `${root}/upload?path=${encodeURIComponent(join(path, file.name))}${flags}${overwrite ? '&overwrite=1' : ''}`;
			await attempt(async () => {
				// a first refusal costs nothing: the panel answers before the file is read
				for (;;) {
					const failure = await put(url, file, (done) => setTransfer({ name: file.name, done, size: file.size }));
					if (!failure) break;
					if (!(await recover(failure, url, true))) throw failure;
				}
				toast(`Uploaded ${file.name}`);
			});
		}
		setTransfer(null);
		void load.reload();
	};
	const drop = (e: DragEvent) => {
		e.preventDefault();
		setOver(false);
		void upload([...e.dataTransfer.files]);
	};

	// through a ref, so that the table is not drawn again for upload progress
	const actions = useRef<Actions>(null!);
	actions.current = { edit, remove };

	const crumbs = path === '/' ? [] : path.slice(1).split('/');
	return (
		<div
			className="flex h-full flex-col p-3"
			onDragOver={(e) => {
				if (!e.dataTransfer.types.includes('Files')) return;
				e.preventDefault();
				setOver(true);
			}}
			onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
			onDrop={drop}
		>
			<div className="mb-3 flex flex-wrap items-center gap-2">
				<nav aria-label="Path" className="flex min-w-0 flex-wrap items-center">
					<Link href={to('/')} className="rounded px-1 hover:text-accent" aria-label="Root">
						/
					</Link>
					{crumbs.map((c, i) => (
						<span key={`${i} ${c}`} className="flex items-center">
							<Link href={to(`/${crumbs.slice(0, i + 1).join('/')}`)} className={`rounded px-1 hover:text-accent ${i === crumbs.length - 1 ? 'font-medium' : 'text-muted'}`}>
								{c}
							</Link>
							{i < crumbs.length - 1 && <span className="text-muted">/</span>}
						</span>
					))}
				</nav>
				<div className="ml-auto flex flex-wrap items-center gap-1">
					{chosen.size > 0 && (
						<button type="button" className="btn btn-danger" onClick={() => remove([...chosen])}>
							<Trash2 size={13} /> Delete {chosen.size}
						</button>
					)}
					{canSudo && (
						<button type="button" className={`btn ${sudo ? '' : 'btn-ghost'}`} aria-pressed={sudo} title="Work with files as root" onClick={() => navigate(sudo ? to(path).replace('&sudo=1', '') : to(path, { sudo: '1' }))}>
							<ShieldCheck size={13} /> As root
						</button>
					)}
					<button type="button" className="btn btn-ghost btn-icon" aria-label="Refresh" title="Refresh" onClick={load.reload}>
						<RotateCw size={13} />
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="New file" title="New file" onClick={newFile}>
						<FilePlus size={14} />
					</button>
					<button type="button" className="btn btn-ghost btn-icon" aria-label="New folder" title="New folder" onClick={newFolder}>
						<FolderPlus size={14} />
					</button>
					<button type="button" className="btn" disabled={transfer !== null} onClick={() => picker.current?.click()}>
						<Upload size={13} /> Upload
					</button>
					<input
						ref={picker}
						type="file"
						multiple
						hidden
						aria-label="Files to upload"
						onChange={(e) => {
							const files = [...(e.target.files ?? [])];
							e.target.value = '';
							void upload(files);
						}}
					/>
				</div>
			</div>
			{transfer && (
				<div className="mb-3 flex items-center gap-3">
					<span className="truncate">{transfer.name}</span>
					<progress className="h-1.5 flex-1" max={transfer.size || 1} value={transfer.done} aria-label={`Uploading ${transfer.name}`} />
					<span className="text-muted">
						{bytes(transfer.done)} of {bytes(transfer.size)}
					</span>
				</div>
			)}
			<div className={`panel min-h-0 overflow-auto ${over ? 'border-accent' : ''}`}>
				<Loader load={load} serverId={s.id}>
					{(dir) => (
						<>
							<Entries dir={dir} path={path} root={root} flags={flags} to={to} chosen={chosen} setChosen={setChosen} actions={actions} />
							{!dir.entries.length && <Empty>This folder is empty. Drop files here to upload them.</Empty>}
							{dir.truncated && <p className="border-t border-line px-3 py-2 text-muted">Only the first 5000 entries are shown.</p>}
						</>
					)}
				</Loader>
			</div>
		</div>
	);
}

interface Actions {
	edit: (e: FileEntry) => void;
	remove: (names: string[]) => void;
}

const Entries = memo(function Entries({
	dir,
	path,
	root,
	flags,
	to,
	chosen,
	setChosen,
	actions,
}: {
	dir: Listing;
	path: string;
	root: string;
	flags: string;
	to: (p: string, extra?: Record<string, string>) => string;
	chosen: ReadonlySet<string>;
	setChosen: (next: ReadonlySet<string>) => void;
	actions: { readonly current: Actions };
}) {
	const [count, setCount] = useState(STEP);
	// observed anew after each step, so it grows again if the end is still in view
	const end = useCallback(
		(el: HTMLTableRowElement) => {
			const seen = new IntersectionObserver((found) => found.some((x) => x.isIntersecting) && setCount(count + STEP));
			seen.observe(el);
			return () => seen.disconnect();
		},
		[count],
	);
	return (
		<table className="grid-table" onKeyDown={rowKeys}>
			<thead>
				<tr>
					<th>
						<input type="checkbox" aria-label="Select all" checked={chosen.size > 0 && chosen.size === dir.entries.length} onChange={(e) => setChosen(new Set(e.target.checked ? dir.entries.map((x) => x.name) : []))} />
					</th>
					<th className="wide">Name</th>
					<th className="num">Size</th>
					<th className="max-md:hidden">Modified</th>
					<th className="max-lg:hidden">Owner</th>
					<th className="max-lg:hidden">Mode</th>
					<th>
						<span className="sr-only">Actions</span>
					</th>
				</tr>
			</thead>
			<tbody>
				{path !== '/' && (
					<tr>
						<td />
						<td className="wide" colSpan={6}>
							<Link data-row href={to(parent(path))} className="flex items-center gap-2 text-muted hover:text-accent">
								<Folder size={14} /> ..
							</Link>
						</td>
					</tr>
				)}
				{dir.entries.slice(0, count).map((e) => {
					const full = join(path, e.name);
					const Icon = e.kind === 'link' ? (isDir(e) ? FolderSymlink : FileSymlink) : isDir(e) ? Folder : File;
					const opens = isDir(e) || (e.target ?? e.kind) === 'file';
					const label = (
						<>
							<Icon size={14} className={`shrink-0 ${isDir(e) ? 'text-accent' : 'text-muted'}`} />
							<span className="truncate">{e.name}</span>
						</>
					);
					return (
						<tr key={e.name}>
							<td>
								<input
									type="checkbox"
									aria-label={`Select ${e.name}`}
									checked={chosen.has(e.name)}
									onChange={() => {
										const next = new Set(chosen);
										if (!next.delete(e.name)) next.add(e.name);
										setChosen(next);
									}}
								/>
							</td>
							<td className="wide">
								{opens ? (
									<Link data-row href={isDir(e) ? to(full) : to(path, { edit: full })} className="flex items-center gap-2 hover:text-accent">
										{label}
									</Link>
								) : (
									<span className="flex items-center gap-2 text-muted">{label}</span>
								)}
							</td>
							<td className="num text-muted">{isDir(e) ? '' : bytes(e.size)}</td>
							<td className="text-muted max-md:hidden">{shortDate(e.mtime)}</td>
							<td className="text-muted max-lg:hidden">{e.owner === e.group ? e.owner : `${e.owner}:${e.group}`}</td>
							<td className="font-mono text-xs text-muted max-lg:hidden">{permissions(e.mode)}</td>
							<td>
								<span className="flex justify-end">
									{opens && (
										<button type="button" className="btn btn-ghost btn-icon" aria-label={`Download ${e.name}`} title={isDir(e) ? 'Download as .tar.gz' : 'Download'} onClick={() => download(`${root}/download?path=${encodeURIComponent(full)}${flags}`, root)}>
											<Download size={13} />
										</button>
									)}
									<button type="button" className="btn btn-ghost btn-icon" aria-label={`Rename or change mode of ${e.name}`} title="Rename or change mode" onClick={() => actions.current.edit(e)}>
										<Pencil size={13} />
									</button>
									<button type="button" className="btn btn-ghost btn-icon" aria-label={`Delete ${e.name}`} title="Delete" onClick={() => actions.current.remove([e.name])}>
										<Trash2 size={13} />
									</button>
								</span>
							</td>
						</tr>
					);
				})}
				{dir.entries.length > count && (
					<tr ref={end}>
						<td colSpan={7} />
					</tr>
				)}
			</tbody>
		</table>
	);
});

/** fetch cannot report upload progress. */
function put(url: string, file: File, progress: (done: number) => void): Promise<Failure | null> {
	return new Promise((resolve) => {
		const x = new XMLHttpRequest();
		x.open('PUT', `/api${url}`);
		x.upload.onprogress = (e) => progress(e.loaded);
		x.onload = () => {
			if (x.status < 300) return resolve(null);
			try {
				const b = JSON.parse(x.responseText);
				resolve(new Failure(b.error, b.message));
			} catch {
				resolve(new Failure('internal', `The panel answered with an error (${x.status}).`));
			}
		};
		x.onerror = () => resolve(new Failure('offline', 'The upload was interrupted.'));
		x.send(file);
	});
}

/** The browser streams the file to disk itself. Sudo has to be unlocked before, since a plain link cannot ask. */
function download(url: string, server: string) {
	void attempt(async () => {
		if (url.includes('&sudo=1')) await api.get(`${server}/files?path=/&sudo=1`, true);
		const a = document.createElement('a');
		a.href = `/api${url}`;
		a.download = '';
		a.click();
	});
}

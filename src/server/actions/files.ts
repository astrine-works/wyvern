import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import type { ClientChannel, FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2';
import type { FileContent, FileEntry, FileKind, Listing } from '../../shared/api.ts';
import { sha256 } from '../crypto.ts';
import { ApiError } from '../errors.ts';
import { type Host, hangUp, type Result } from '../ssh/host.ts';
import { type Cmd, sh } from '../ssh/sh.ts';

const MAX_ENTRIES = 5_000;
export const MAX_EDIT = 2 * 1024 * 1024;

const kindOf = (mode: number): FileKind => {
	const type = mode & 0o170000;
	return type === 0o040000 ? 'dir' : type === 0o100000 ? 'file' : type === 0o120000 ? 'link' : 'other';
};

const EXISTS = 90;
const CHANGED = 91;
const PARTIAL = 92;
const MOVED = 93;

/** cd, with an explanation that reads the same in every shell. */
const cd = (dir: string, follow: boolean): Cmd =>
	sh`cd ${follow ? '-L' : '-P'} -- ${dir} 2>/dev/null || { if [ ! -e ${dir} ]; then echo "no such file"; elif [ ! -d ${dir} ]; then echo "it is not a directory"; else echo "permission denied"; fi >&2; exit 1; }`;

/**
 * As root, a path is not trustworthy: whoever owns a folder on the way can swap it, or the file,
 * for a link while we work. So the folder is entered once and must be the one that was asked for,
 * and files are then used relative to it or through an open descriptor.
 * Without sudo the user can only reach what they could reach anyway, and links are followed.
 */
const enter = (dir: string, sudo: boolean): Cmd =>
	sudo ? sh`${cd(dir, false)}; if [ "$(pwd -P)" != ${dir} ]; then exit ${MOVED}; fi` : cd(dir, true);
/** Whether only root can put things into the current folder, so that a link in it is root's own. */
const rootsFolder = sh`case $(stat -c '%u:%A' .) in 0:d????-??-*) true;; *) false;; esac`;
/** Opens ./name as descriptor 3. As root it must be that very file, not something a link points at. */
const openFile = (dir: string, name: string, sudo: boolean): Cmd =>
	sudo ? sh`exec 3< ${`./${name}`}; if [ "$(readlink /proc/self/fd/3)" != ${posix.join(dir, name)} ]; then exit ${MOVED}; fi` : sh`exec 3< ${`./${name}`}`;

function split(path: string) {
	const name = posix.basename(path);
	if (!name) throw new ApiError('bad-request', 'Choose a file or folder first.');
	return { dir: posix.dirname(path), name };
}

function check(r: Result, path: string): Result {
	if (r.code === 0) return r;
	if (r.code === EXISTS) throw new ApiError('conflict', `${path} already exists.`);
	if (r.code === CHANGED) throw new ApiError('conflict', `${path} was changed on the server after you opened it.`);
	if (r.code === PARTIAL) throw new ApiError('remote', 'The upload was cut short. Nothing was changed.');
	if (r.code === MOVED) throw new ApiError('conflict', `${path} is a link or was moved. Open its real location to change it as root.`);
	throw failure(r.err, path);
}
function failure(text: string, path: string): ApiError {
	if (/permission denied|operation not permitted/i.test(text)) return new ApiError('forbidden', `No permission for ${path}.`);
	if (/no such file|nonexistent directory|directory nonexistent/i.test(text)) return new ApiError('not-found', `${path} does not exist.`);
	return new ApiError('remote', text.trim().slice(0, 500) || `Could not work with ${path}.`);
}

const sort = (entries: FileEntry[]) =>
	entries.sort((a, b) => Number((b.target ?? b.kind) === 'dir') - Number((a.target ?? a.kind) === 'dir') || a.name.localeCompare(b.name));

export async function listDir(h: Host, path: string, sudo: boolean): Promise<Listing> {
	return sudo ? listAsRoot(h, path) : listSftp(h, path);
}

const call = <T>(path: string, fn: (cb: (e: Error | undefined | null, v: T) => void) => void) =>
	new Promise<T>((resolve, reject) => fn((e, v) => (e ? reject(failure(e.message, path)) : resolve(v))));

/** Stops reading by itself: a hostile server could otherwise list files forever. */
async function readEntries(s: SFTPWrapper, path: string): Promise<FileEntryWithStats[]> {
	const handle = await call<Buffer>(path, (cb) => s.opendir(path, cb));
	try {
		const all: FileEntryWithStats[] = [];
		while (all.length <= MAX_ENTRIES + 2) {
			const more = await new Promise<FileEntryWithStats[] | null>((resolve, reject) =>
				s.readdir(handle, (e, list) => {
					if (!e) resolve(list);
					else if ((e as { code?: number }).code === 1) resolve(null); // end of file
					else reject(failure(e.message, path));
				}),
			);
			if (!more) break;
			all.push(...more);
		}
		return all;
	} finally {
		s.close(handle, () => {});
	}
}

function listSftp(h: Host, path: string): Promise<Listing> {
	return h.sftp(async (s: SFTPWrapper) => {
		const raw = await readEntries(s, path);
		const shown = raw.filter((f) => f.filename !== '.' && f.filename !== '..');
		const entries = await Promise.all(
			shown.slice(0, MAX_ENTRIES).map(async ({ filename, longname, attrs }): Promise<FileEntry> => {
				const kind = kindOf(attrs.mode);
				// longname is `ls -l` output, the only place SFTP v3 puts names instead of IDs
				const [, , owner, group] = longname.split(/\s+/);
				let target: FileEntry['target'] = null;
				if (kind === 'link') {
					const to = await call<Stats>(path, (cb) => s.stat(posix.join(path, filename), cb)).catch(() => null);
					if (to) target = kindOf(to.mode) === 'dir' ? 'dir' : 'file';
				}
				return {
					name: filename,
					kind,
					target,
					size: attrs.size,
					mtime: attrs.mtime * 1000,
					mode: attrs.mode & 0o7777,
					owner: owner ?? String(attrs.uid),
					group: group ?? String(attrs.gid),
				};
			}),
		);
		return { path, entries: sort(entries), truncated: shown.length > MAX_ENTRIES };
	});
}

async function listAsRoot(h: Host, path: string): Promise<Listing> {
	// First a record per entry: link target, space, name, NUL. Names may contain anything but NUL.
	// After an empty record, one stat for all of them, since starting one per file takes seconds.
	const cmd = sh`${cd(path, false)}
printf '%s\0' "$(pwd -P)"
n=0
for f in * .*; do
	if [ "$f" = . ] || [ "$f" = .. ]; then continue; fi
	if [ ! -e "$f" ] && [ ! -L "$f" ]; then continue; fi
	n=$((n + 1)); if [ $n -gt ${MAX_ENTRIES + 1} ]; then break; fi
	t=-
	if [ -L "$f" ]; then if [ -d "$f" ]; then t=dir; elif [ -e "$f" ]; then t=file; fi; fi
	printf '%s %s\0' "$t" "$f"
done
printf '\0'
printf './%s\0' * .* | xargs -0 stat -c '%f %s %Y %U %G %n' -- 2>/dev/null | head -n ${2 * MAX_ENTRIES + 10}`;
	const r = check(await h.run(cmd, { sudo: true, timeout: 60_000 }), path);
	const [real = path, ...rest] = r.out.split('\0');
	const end = rest.indexOf('');
	const stats = rest.slice(end + 1).join('\0');
	let at = 0;
	const entries = rest.slice(0, Math.max(0, end)).flatMap((rec): FileEntry[] => {
		const space = rec.indexOf(' ');
		const target = rec.slice(0, space);
		const name = rec.slice(space + 1);
		// No name has a slash, so "./" only starts a line of stat. Both went through the folder in the
		// same order, so the search goes on from the last hit. A file that just vanished is left out.
		const tail = ` ./${name}\n`;
		const i = stats.indexOf(tail, at);
		if (i < 0) return [];
		const [mode, size, mtime, owner, group] = stats.slice(stats.lastIndexOf('\n', i) + 1, i).split(' ');
		if (!group) return [];
		at = i + tail.length;
		const m = Number.parseInt(mode!, 16);
		return [
			{
				name,
				kind: kindOf(m),
				target: target === '-' ? null : (target as 'file' | 'dir'),
				size: Number(size),
				mtime: Number(mtime) * 1000,
				mode: m & 0o7777,
				owner: owner!,
				group,
			},
		];
	});
	return { path: real, entries: sort(entries.slice(0, MAX_ENTRIES)), truncated: entries.length > MAX_ENTRIES };
}

export async function homeDir(h: Host): Promise<string> {
	return (await h.ok(sh`cd && pwd`)).trim() || '/';
}

export async function readText(h: Host, path: string, sudo: boolean): Promise<FileContent> {
	const cmd = sh`[ ! -d ${path} ] || { echo "it is a directory" >&2; exit 1; }
stat -L -c '%f %s %U' -- ${path} && head -c ${MAX_EDIT + 1} -- ${path}`;
	const r = check(await h.run(cmd, { sudo }), path);
	const nl = r.bytes.indexOf(10);
	const [mode, size, owner] = r.bytes.subarray(0, nl).toString('utf8').split(' ');
	const body = r.bytes.subarray(nl + 1);
	if (Number(size) > MAX_EDIT || body.length > MAX_EDIT) throw new ApiError('unsupported', 'This file is larger than 2 MB. Download it instead.');
	if (body.includes(0)) throw new ApiError('unsupported', 'This is a binary file. Download it instead.');
	let content: string;
	try {
		content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
	} catch {
		// saving it back would replace every byte that is not valid UTF-8
		throw new ApiError('unsupported', 'This file is not UTF-8 text. Download it instead.');
	}
	return { path, content, hash: sha256(body), mode: Number.parseInt(mode!, 16) & 0o7777, owner: owner! };
}

/**
 * Writes into the existing file, so owner, mode and links stay. The content is received in
 * full before the file is touched. `base` is the hash the edit started from, null for a new file.
 */
export async function writeText(h: Host, path: string, content: string, base: string | null, sudo: boolean): Promise<string> {
	const body = Buffer.from(content, 'utf8');
	if (body.length > MAX_EDIT) throw new ApiError('bad-request', 'The editor saves files up to 2 MB.');
	const { dir, name } = split(path);
	// one descriptor for the check and the write, so nothing can change places in between
	const target =
		base === null
			? sh`if [ -e ${`./${name}`} ] || [ -L ${`./${name}`} ]; then exit ${EXISTS}; fi
set -C; cat "$t" > ${`./${name}`}`
			: sh`if [ ! -f ${`./${name}`} ]; then exit ${CHANGED}; fi
exec 3< ${`./${name}`}
${sudo ? sh`[ "$(readlink /proc/self/fd/3)" = ${posix.join(dir, name)} ] || ${rootsFolder} || exit ${MOVED}` : sh``}
if [ ! -f /proc/self/fd/3 ] || [ "$(sha256sum <&3 | cut -d' ' -f1)" != ${base} ]; then exit ${CHANGED}; fi
cat "$t" > /proc/self/fd/3`;
	const cmd = sh`t=$(mktemp) || exit 1
trap 'rm -f "$t"' EXIT
cat > "$t" || exit 1
if [ "$(wc -c < "$t")" -ne ${body.length} ]; then exit ${PARTIAL}; fi
${enter(dir, sudo)}
${target}`;
	check(await h.run(cmd, { sudo, stdin: body }), path);
	return sha256(body);
}

/**
 * Streams into a private folder beside the target, on the same disk, which only the uploading
 * user can enter. The target changes once every byte is there.
 */
export async function upload(h: Host, path: string, body: Readable, size: number, opts: { sudo: boolean; overwrite: boolean }) {
	const { dir, name } = split(path);
	const cmd = sh`${enter(dir, opts.sudo)}
n=${`./${name}`}
if [ -d "$n" ]; then echo "it is a directory" >&2; exit 1; fi
new=1
if [ -e "$n" ] || [ -L "$n" ]; then
	if [ ${opts.overwrite ? 1 : 0} = 0 ]; then exit ${EXISTS}; fi
	if [ ! -f "$n" ]; then exit ${MOVED}; fi
	${openFile(dir, name, opts.sudo)}
	new=0
fi
exec 4< .
d=$(mktemp -d ./.wyvern-XXXXXX) || exit 1
trap 'rm -f ./part; cd /proc/self/fd/4 && rm -rf -- "$d"' EXIT
trap 'exit 1' HUP INT TERM
cd -P -- "$d" || exit 1
if [ "$(stat -c '%u %a' .)" != "$(id -u) 700" ]; then exit ${MOVED}; fi
echo ready
cat > ./part || exit 1
if [ "$(wc -c < ./part)" -ne ${size} ]; then exit ${PARTIAL}; fi
if [ $new = 0 ]; then cat ./part > /proc/self/fd/3
else chmod "$(printf %o $((0666 & ~$(umask))))" ./part && mv -T -- ./part ${`/proc/self/fd/4/${name}`}; fi`;
	const ch = await h.spawn(cmd, { sudo: opts.sudo });
	let err = '';
	ch.stderr.on('data', (d: Buffer) => {
		if (err.length < 4096) err += d.toString('utf8');
	});
	ch.stderr.resume();
	let started = () => {};
	const ready = new Promise<void>((resolve) => (started = resolve));
	ch.on('data', () => started());
	let closed = false;
	const done = new Promise<number | null | undefined>((resolve) =>
		ch.on('close', (code?: number | null) => {
			closed = true;
			started();
			resolve(code);
		}),
	);
	ch.on('error', () => {});
	const slow = setTimeout(() => hangUp(ch), 30_000);
	await ready;
	clearTimeout(slow);
	// pipeline() would destroy the request, and with it the connection that carries our answer
	body.once('close', () => body.readableEnded || hangUp(ch));
	if (!closed) body.pipe(ch);
	const code = await done;
	body.unpipe(ch);
	body.resume(); // a refusal comes before the file: the rest is read and dropped
	if (code === undefined) throw new ApiError('unreachable', 'The connection was lost during the upload.');
	if (code !== 0) check({ code, bytes: Buffer.alloc(0), out: '', err }, path);
}

export interface Download {
	name: string;
	size: number | null;
	body: AsyncIterable<Buffer>;
	/** Frees the channel, also when the browser left in the middle. */
	cancel: () => void;
}

/**
 * Passes on exactly the announced bytes. A hostile server that sends more could otherwise append
 * a whole HTTP response, which the browser would take as the panel's answer to its next request.
 */
async function* exactly(ch: ClientChannel, size: number | null, fine: (code: number | null | undefined) => boolean): AsyncGenerator<Buffer> {
	ch.stderr.resume();
	const code = new Promise<number | null | undefined>((resolve) => ch.on('close', resolve));
	let left = size ?? Number.POSITIVE_INFINITY;
	// left open at the end of the data, or the exit code would not arrive any more
	for await (const d of ch.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
		if (d.length >= left) {
			yield d.subarray(0, left);
			return;
		}
		left -= d.length;
		yield d;
	}
	// without a length, only the exit code tells a complete file from a lost connection
	if (size !== null || !fine(await code)) throw new Error('The download was cut short');
}
const streamed = (name: string, size: number | null, ch: ClientChannel, fine: (code: number | null | undefined) => boolean): Download => ({
	name,
	size,
	body: exactly(ch, size, fine),
	cancel: () => hangUp(ch),
});

/** A file as it is, or a directory as .tar.gz. */
export async function download(h: Host, path: string, sudo: boolean): Promise<Download> {
	const r = check(await h.run(sh`stat -L -c '%f %s' -- ${path} && [ -r ${path} ] || { echo "permission denied" >&2; exit 1; }`, { sudo }), path);
	const [mode, bytes] = r.out.trim().split(' ');
	const kind = kindOf(Number.parseInt(mode!, 16));
	const base = posix.basename(path) || 'root';
	if (kind === 'dir') {
		const cmd = sh`tar -C ${posix.dirname(path)} -czf - -- ${posix.basename(path) || '.'} 2>/dev/null`;
		return streamed(`${base}.tar.gz`, null, await h.spawn(cmd, { sudo }), (c) => c === 0 || c === 1); // 1: a file changed while it was read
	}
	if (kind !== 'file') throw new ApiError('unsupported', 'Only files and directories can be downloaded.');
	const size = Number(bytes);
	if (!Number.isSafeInteger(size) || size < 0) throw new ApiError('remote', 'The server reported an impossible size.');
	// head keeps a growing log to the announced size. Files in /proc report 0 and are read to the end.
	const cmd = size ? sh`head -c ${size} -- ${path}` : sh`cat -- ${path}`;
	return streamed(base, size || null, await h.spawn(cmd, { sudo }), (c) => c === 0);
}

export async function makeDir(h: Host, path: string, sudo: boolean) {
	const { dir, name } = split(path);
	check(await h.run(sh`${enter(dir, sudo)}; if [ -e ${`./${name}`} ]; then exit ${EXISTS}; fi; mkdir -- ${`./${name}`}`, { sudo }), path);
}
export async function rename(h: Host, from: string, to: string, sudo: boolean) {
	const [a, b] = [split(from), split(to)];
	const cmd = sh`${enter(a.dir, sudo)}; exec 3< .; ${enter(b.dir, sudo)}
if [ -e ${`./${b.name}`} ] || [ -L ${`./${b.name}`} ]; then exit ${EXISTS}; fi
mv -T -- ${`/proc/self/fd/3/${a.name}`} ${`./${b.name}`}`;
	check(await h.run(cmd, { sudo }), to);
}
export async function chmod(h: Host, path: string, mode: number, sudo: boolean) {
	const { dir, name } = split(path);
	const octal = mode.toString(8).padStart(4, '0');
	const act = sudo
		? sh`if [ ! -f ${`./${name}`} ] && [ ! -d ${`./${name}`} ]; then exit ${MOVED}; fi; ${openFile(dir, name, sudo)}; chmod ${octal} /proc/self/fd/3`
		: sh`chmod ${octal} -- ${`./${name}`}`;
	check(await h.run(sh`${enter(dir, sudo)}; ${act}`, { sudo }), path);
}
export async function remove(h: Host, paths: string[], sudo: boolean) {
	for (const p of paths) {
		if (p.split('/').length < 3) throw new ApiError('forbidden', `Wyvern does not delete ${p}. Use a terminal if you really mean it.`);
	}
	// rm does not follow links below its starting point
	const steps = [...Map.groupBy(paths.map(split), (p) => p.dir)].map(([dir, files]) => sh`( ${enter(dir, sudo)}; rm -rf -- ${files.map((f) => `./${f.name}`)} ) || exit $?`);
	check(await h.run(steps.reduce((a, b) => sh`${a}
${b}`), { sudo, timeout: 300_000 }), paths.length === 1 ? paths[0]! : 'the selection');
}

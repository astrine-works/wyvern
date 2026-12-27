import { randomBytes } from 'node:crypto';
import type { NewSite, PackageManager, Site, SiteFile, WebInstall, WebKind, WebServer } from '../../shared/api.ts';
import { sha256 } from '../crypto.ts';
import { ApiError } from '../errors.ts';
import { apacheFacts, apacheIncludes, caddyFacts, caddyImports, caddyPort, nginxFacts, nginxIncludes, type SiteFacts } from '../parse/sites.ts';
import type { Host } from '../ssh/host.ts';
import { listListeners } from './network.ts';
import { detached, manager } from './system.ts';
import { Cmd, sh } from '../ssh/sh.ts';

/** Where a web server looks for site files. */
type Place =
	/** Files wait in one folder and count once they are linked from another. */
	| { style: 'links'; available: string; enabled: string; ext: string }
	/** Every file with the extension counts. Without one, there is no name that turns a file off. */
	| { style: 'folder'; dir: string; ext: string };

interface Kind {
	title: string;
	facts: (text: string) => SiteFacts;
	includes: (text: string) => string[];
	/** The folder that is set up when there is no place for site files yet. */
	setup: { dir: string; ext: string; into: (config: string) => string | null };
}
const nginxKind = (title: string): Kind => ({
	title,
	facts: nginxFacts,
	includes: nginxIncludes,
	setup: {
		dir: 'conf.d',
		ext: '.conf',
		into: (c) => (/^[ \t]*http\s*\{/m.test(c) ? c.replace(/^[ \t]*http\s*\{/m, (m) => `${m}\n    include conf.d/*.conf;`) : null),
	},
});
const kinds: Record<WebKind, Kind> = {
	nginx: nginxKind('nginx'),
	openresty: nginxKind('OpenResty'),
	caddy: { title: 'Caddy', facts: caddyFacts, includes: caddyImports, setup: { dir: 'sites', ext: '.caddy', into: (c) => `${c.trimEnd()}\n\nimport sites/*.caddy\n`.trimStart() } },
	apache: { title: 'Apache', facts: apacheFacts, includes: apacheIncludes, setup: { dir: 'conf.d', ext: '.conf', into: (c) => `${c.trimEnd()}\n\nIncludeOptional conf.d/*.conf\n` } },
};

/** One web server as found on a host, with what is needed to change it. */
interface Web extends WebServer {
	bin: string;
	text: string;
	base: string;
	places: Place[];
	/** The links that turn a file on. */
	links: Map<string, string[]>;
}

const tuples = (text: string, size: number): string[][] => {
	const parts = text.split('\0');
	return Array.from({ length: Math.floor(parts.length / size) }, (_, i) => parts.slice(i * size, (i + 1) * size));
};

const look = sh`one() {
[ -x "$2" ] && [ -f "$4" ] || return 0
b=$(readlink -f -- "$2")
if [ -d /run/systemd/system ]; then r=$(systemctl is-active "$3" 2>/dev/null); else r=inactive; pgrep -x "$5" >/dev/null 2>&1 && r=active; fi
printf '%s\0%s\0%s\0%s\0%s\0%s\0' "$1" "$b" "$3" "$4" "$r" "$("$2" $6 2>&1 | tr -d '\0' | head -c 8000)"
head -c 200000 -- "$4" 2>/dev/null | tr -d '\0'; printf '\0'
}
o=/usr/local/openresty/nginx
n=$(readlink -f -- "$(command -v nginx)" 2>/dev/null)
c=$(readlink -f -- "$(command -v caddy)" 2>/dev/null)
[ "$n" = "$o/sbin/nginx" ] || one nginx "$n" nginx /etc/nginx/nginx.conf nginx -v
one openresty "$o/sbin/nginx" openresty "$o/conf/nginx.conf" nginx -v
one caddy "$c" caddy /etc/caddy/Caddyfile caddy version
one apache /usr/sbin/apache2 apache2 /etc/apache2/apache2.conf apache2 -v
[ -f /etc/httpd/conf/httpd.conf ] && one apache /usr/sbin/httpd httpd /etc/httpd/conf/httpd.conf httpd -v
[ -f /etc/apache2/httpd.conf ] && one apache /usr/sbin/httpd apache2 /etc/apache2/httpd.conf httpd -v
command -v certbot >/dev/null && printf 'certbot\0\0\0\0\0\0\0' || true`;

const listing = (dirs: string[]) => sh`for d in ${dirs}; do for f in "$d"/*; do
[ -f "$f" ] || [ -L "$f" ] || continue
r=0; [ -r "$f" ] && r=1
printf '%s\0%s\0%s\0' "$f" "$(readlink -f -- "$f")" "$r"
head -c 65536 -- "$f" 2>/dev/null | tr -d '\0'; printf '\0'
done; done`;

function placesOf(includes: string[], base: string): Place[] {
	return includes.slice(0, 50).flatMap((i): Place[] => {
		const path = i.startsWith('/') ? i : `${base}/${i}`;
		const m = /^(.+)\/\*((?:\.[\w-]+)*)$/.exec(path);
		if (!m) return [];
		const [dir, ext] = [m[1]!, m[2]!];
		if (/\/((mods|modules|conf)-enabled|conf\.modules\.d)$/.test(dir)) return [];
		return dir.endsWith('/sites-enabled') ? [{ style: 'links', available: dir.replace(/enabled$/, 'available'), enabled: dir, ext }] : [{ style: 'folder', dir, ext }];
	});
}

const OFF = '.disabled';
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

async function scan(h: Host): Promise<Web[]> {
	const rows = tuples(await h.ok(look), 7) as [string, string, string, string, string, string, string][];
	const certbot = rows.some((r) => r[0] === 'certbot');
	return Promise.all(
		rows
			.filter((r) => r[0] !== 'certbot')
			.map(async ([id, bin, unit, config, state, about, seen]) => {
				const kind = id as WebKind;
				// not every account may read the config. Without the sudo password yet, it stays unknown
				const text = seen || (await h.ok(sh`head -c 200000 -- ${config}`, { sudo: true }).catch(() => ''));
				const { title, facts, includes } = kinds[kind];
				const base = config.replace(/\/(conf\/httpd\.conf|[^/]+)$/, '');
				const places = placesOf(includes(text), base);
				const dirs = [...new Set(places.flatMap((p) => (p.style === 'links' ? [p.available, p.enabled] : [p.dir])))];
				const files = dirs.length ? (tuples(await h.ok(listing(dirs)), 4) as [string, string, string, string][]) : [];
				const links = new Map<string, string[]>();
				const leadTo = new Map<string, Set<string>>(); // links by the file they end at
				const sites: Site[] = [];
				const add = (file: string, name: string, content: string, readable: boolean, more: Pick<Site, 'enabled' | 'canToggle' | 'main'>) => {
					const { blocks, ...f } = facts(content);
					if (kind === 'caddy') f.port = caddyPort(text, f.names[0] ?? '');
					if (blocks || !readable) sites.push({ file, name, readable, ...f, ...more });
				};
				for (const p of places) {
					const inDir = (dir: string) => files.filter(([f]) => f.slice(0, f.lastIndexOf('/')) === dir);
					if (p.style === 'folder') {
						for (const [file, , readable, content] of inDir(p.dir)) {
							const on = file.endsWith(p.ext);
							if (!on && !file.endsWith(p.ext + OFF)) continue;
							add(file, baseName(file).slice(0, -(p.ext.length + (on ? 0 : OFF.length)) || undefined), content, readable === '1', { enabled: on, canToggle: p.ext !== '', main: false });
						}
						continue;
					}
					for (const [link, real] of inDir(p.enabled)) if (link !== real && link.endsWith(p.ext)) leadTo.set(real, (leadTo.get(real) ?? new Set()).add(link));
					for (const [file, real, readable, content] of [...inDir(p.available), ...inDir(p.enabled).filter(([f, r]) => f === r)]) {
						if (!file.endsWith(p.ext)) continue;
						const direct = file.startsWith(`${p.enabled}/`); // a plain file, not a link
						const on = [...(leadTo.get(real) ?? [])];
						links.set(file, on);
						add(file, p.ext ? baseName(file).slice(0, -p.ext.length) : baseName(file), content, readable === '1', { enabled: direct || on.length > 0, canToggle: !direct, main: false });
					}
				}
				add(config, baseName(config), text, seen !== '', { enabled: true, canToggle: false, main: true });
				return { id: kind, title, version: /\d+\.\d+[\w.]*/.exec(about)?.[0] ?? '', unit, running: state === 'active' || state === 'reloading', config, canCreate: places.length > 0, certbot: certbot && kind !== 'caddy', sites, bin, text, base, places, links };
			}),
	);
}

/** Waits for a change that is under way, so that the list is not of a moment in between. */
export const listSites = (h: Host): Promise<WebServer[]> => inTurn(h, async () => (await scan(h)).map(({ bin: _b, text: _t, base: _d, places: _p, links: _l, ...w }) => w));
async function find(h: Host, id: WebKind): Promise<Web> {
	const w = (await scan(h)).find((x) => x.id === id);
	if (!w) throw new ApiError('not-found', `${kinds[id].title} is not on ${h.target.name} any more.`);
	return w;
}
/** Only files that the scan turned up can be named, so this cannot be used to reach others. */
async function findSite(h: Host, id: WebKind, file: string): Promise<{ w: Web; site: Site }> {
	const w = await find(h, id);
	const site = w.sites.find((s) => s.file === file);
	if (!site) throw new ApiError('not-found', 'That site is no longer there.');
	return { w, site };
}

export async function readSite(h: Host, id: WebKind, file: string): Promise<SiteFile> {
	const { site } = await findSite(h, id, file);
	const content = await h.ok(sh`cat -- ${site.file}`, { sudo: !site.readable, max: 1024 * 1024 });
	return { content, hash: sha256(content) };
}

// ---- changing ----

/** Finds the main process as $m, empty when there is none. $s is set when systemd runs it. */
const mainCmd = (w: Web): Cmd => sh`m=; s=
if [ -d /run/systemd/system ] && systemctl is-active --quiet ${w.unit}; then s=1; m=$(systemctl show -p MainPID --value ${w.unit})
else for p in $(pgrep -x ${baseName(w.bin)}); do
[ "$(readlink "/proc/$p/ns/mnt")" = "$(readlink /proc/self/ns/mnt)" ] && [ "$(readlink -f "/proc/$p/exe")" = ${w.bin} ] && { m=$p; break; }
done; fi
[ "$m" != 0 ] || m=`;
/** Turns an environment, with NUL and newline swapped for newline and \x01, into export lines. Bash refuses to set the names left out. */
const toExports = [...['UID', 'EUID', 'PPID', 'SHELLOPTS', 'BASHOPTS', 'BASH_VERSINFO'].map((n) => `/^${n}=/d`), String.raw`s/'/'\\''/g`, String.raw`s/^\([A-Za-z_][A-Za-z0-9_]*\)=\(.*\)$/export \1='\2'/p`].join('\n');
/**
 * Runs Caddy with the environment of the one that is running, since a Caddyfile may use its
 * variables, and a missing one silently becomes nothing. In some containers not even root may read
 * it. That does no harm if the service has no variables of its own. Needs $m and $s.
 *
 * A process can write anything into its environment, and any account can start a Caddy. So what
 * comes from there is only used with the rights of the account that the process runs as. The
 * owner of its folder in /proc does not tell, since a process can make that root. It travels
 * over a pipe because it holds secrets and everyone can read command lines.
 */
function caddyCmd(w: Web, args: string[]): Cmd {
	const run = [w.bin, ...args, '--config', w.config, '--adapter', 'caddyfile'];
	const load = sh`exec env -i "PATH=$PATH" sh -c 'eval "$(cat)"; exec "$@"' sh ${run}`;
	return sh`if [ -n "$m" ] && cat "/proc/$m/environ" >/dev/null 2>&1; then
u=$(sed -n 's/^Uid:[^0-9]*\([0-9]*\).*/\1/p' "/proc/$m/status"); o=$(getent passwd "$u")
tr '\000\n' '\n\001' < "/proc/$m/environ" | sed -n ${toExports} | tr '\001' '\n' | if [ "$u" = 0 ]; then ( ${load} )
elif [ -z "$u" ] || [ -z "$o" ]; then echo 'Caddy runs as an account that this system does not know. Make this change in the terminal.'; false
elif setpriv --help 2>&1 | grep -q -e --init-groups; then setpriv --reuid "$u" --regid "$(echo "$o" | cut -d: -f4)" --init-groups sh -c ${load.toString()}
else su -s /bin/sh -c ${load.toString()} "$(echo "$o" | cut -d: -f1)"; fi
elif [ -n "$s" ] && [ -n "$(systemctl show -p Environment -p EnvironmentFiles --value ${w.unit})" ]; then echo 'This system does not let Wyvern read the environment variables of Caddy, and the config may need them. Make this change in the terminal.'; false
else ${run}; fi`;
}

/** Caddy is asked only for the syntax: its full check, run as root, leaves files behind that the service cannot open. */
function testCmd(w: Web): Cmd {
	if (w.id === 'caddy') return sh`{ ${mainCmd(w)}
${caddyCmd(w, ['adapt'])}; }`;
	return w.bin.endsWith('/apache2') ? sh`apache2ctl configtest` : sh`${w.bin} -t`;
}

/**
 * Defines load(), which makes a running server take the new config and fails unless it did. It sets
 * $idle when nothing is running.
 *
 * A reload of nginx or Apache only sends a signal. With a port that is taken nginx keeps its old
 * config, and Apache quits over a missing certificate, both after a clean test. New workers under
 * the same main process are the proof that it worked. The old ones answer for 100 ms more.
 *
 * Caddy says itself whether it worked. It is not asked through systemd: after a config that it
 * refuses, some versions leave the unit "reloading", and systemctl then waits for 90 seconds. A
 * forced reload of the old files ends that state.
 */
function loadCmd(w: Web): Cmd {
	const find = sh`idle=; ${mainCmd(w)}
if [ -z "$m" ]; then idle=1; return 0; fi`;
	if (w.id === 'caddy') return sh`load() { ${find}
${caddyCmd(w, ['reload', '--force'])}; }`;
	const [signal, logs] = w.id === 'apache' ? ['USR1', ['/var/log/apache2/error.log', '/var/log/httpd/error_log']] : ['HUP', ['/var/log/nginx/error.log', w.base.replace(/\/conf$/, '/logs/error.log')]];
	return sh`load() { ${find}
c=$(pgrep -n -P "$m")
if [ -n "$s" ]; then systemctl reload ${w.unit} || return 1; else kill -${new Cmd(signal)} "$m" || return 1; fi
i=0; while [ $i -lt 40 ]; do
sleep 0.2; i=$((i+1)); n=$(pgrep -n -P "$m")
if [ ! -d "/proc/$m" ]; then echo 'It stopped instead of loading the config.'; tail -q -n 4 ${logs} 2>/dev/null; return 1; fi
if [ -n "$n" ] && [ "$n" != "$c" ]; then sleep 0.3; return 0; fi
done
echo 'It kept its old config. Another program may be using the port.'; tail -q -n 4 ${logs} 2>/dev/null; return 1; }`;
}

/**
 * One part of a change. `check` runs before anything is touched. `undo` looks at what is there
 * instead of remembering what was done, so it is right after any interruption. `done` clears what
 * `undo` would have needed, once the new config is loaded.
 */
interface Step {
	check?: Cmd;
	change: Cmd;
	undo: Cmd;
	done?: Cmd;
}
const join = (cmds: Cmd[], by: Cmd) => cmds.reduce((a, b) => sh`${a}${by}${b}`);
const absent = (path: string) => sh`{ { [ ! -e ${path} ] && [ ! -L ${path} ]; } || { echo ${`${path} already exists.`} >&2; false; }; }`;
/**
 * A place near a file, so that a rename is all it takes, under a name that no include picks up: `*`
 * skips the dot, except in Caddy, and `*.conf` wants another end. Where any name counts, one folder up.
 */
function aside(w: Web, path: string): string {
	let dir = path.slice(0, path.lastIndexOf('/'));
	if (w.places.some((p) => p.style === 'folder' && p.ext === '' && p.dir === dir)) dir = dir.slice(0, dir.lastIndexOf('/'));
	return `${dir}/.wyvern-${randomBytes(4).toString('hex')}-${baseName(path)}.kept`;
}

function hide(w: Web, path: string): Step {
	const kept = aside(w, path);
	return { change: sh`mv -T -- ${path} ${kept}`, undo: sh`{ [ ! -e ${kept} ] && [ ! -L ${kept} ]; } || mv -T -f -- ${kept} ${path}`, done: sh`rm -f -- ${kept}` };
}
const rename = (from: string, to: string): Step => ({ check: absent(to), change: sh`mv -T -- ${from} ${to}`, undo: sh`[ -e ${from} ] || mv -T -- ${to} ${from}` });
const link = (target: string, path: string): Step => ({ check: absent(path), change: sh`ln -s -T -- ${target} ${path}`, undo: sh`rm -f -- ${path}` });
/** A hard link puts the file there whole or not at all, and never over another one. */
function add(w: Web, path: string): Step {
	const draft = aside(w, path);
	return {
		check: absent(path),
		change: sh`cat "$t/new" > ${draft} && ln -T -- ${draft} ${path}`,
		undo: sh`{ [ "$(stat -c %i -- ${draft} 2>/dev/null)" != "$(stat -c %i -- ${path} 2>/dev/null)" ] || rm -f -- ${path}; } && rm -f -- ${draft}`,
		done: sh`rm -f -- ${draft}`,
	};
}
/**
 * `real` has no links in its path. Its owner and mode stay. The folder may belong to someone else,
 * who could put a link in the place of the draft, so the draft is complete before it goes there.
 */
function overwrite(w: Web, real: string, hash: string): Step {
	const [draft, kept] = [aside(w, real), aside(w, real)];
	return {
		check: sh`{ [ "$(sha256sum < ${real} | cut -d' ' -f1)" = ${hash} ] || { echo 'Someone changed this file in the meantime. Open it again to see their version.' >&2; false; }; }`,
		change: sh`cp -p -- ${real} "$t/draft" && cat "$t/new" > "$t/draft" && cp -p -- "$t/draft" ${draft} && { ln -T -- ${real} ${kept} 2>/dev/null || cp -p -- ${real} ${kept}; } && mv -T -f -- ${draft} ${real}`,
		undo: sh`rm -f -- ${draft} && { [ ! -e ${kept} ] || mv -T -f -- ${kept} ${real}; } && rm -f -- ${kept}`,
		done: sh`rm -f -- ${kept}`,
	};
}

const turns = new WeakMap<Host, Promise<unknown>>();
/** One change per host at a time. The next one looks again, since its test covers what the last one left. */
function inTurn<T>(h: Host, fn: () => Promise<T>): Promise<T> {
	const turn = (turns.get(h) ?? Promise.resolve()).then(fn, fn);
	turns.set(h, turn);
	return turn;
}

/**
 * Makes a change, tests the config and loads it, as one script on the server that goes on if the
 * connection drops. Whatever fails, the files are put back. Returns whether the server is running
 * and took the config.
 */
async function change(h: Host, w: Web, steps: Step[], content = ''): Promise<boolean> {
	const checks = steps.flatMap((s) => s.check ?? []);
	const done = steps.flatMap((s) => s.done ?? []);
	const nl = new Cmd('\n');
	const script = sh`umask 022; t=$(mktemp -d) || exit 1
cat > "$t/new" && [ "$(wc -c < "$t/new")" -eq ${Buffer.byteLength(content)} ] || { rm -rf "$t"; echo 'The connection broke before the config arrived.' >&2; exit 1; }
${checks.length ? sh`${join(checks, sh` && `)} || { rm -rf "$t"; exit 76; }` : sh``}
${loadCmd(w)}
fail() { trap '' HUP INT TERM; bad=
${join(steps.toReversed().map((s) => sh`{ ${s.undo}; } || bad=1`), nl)}
if [ "$1" = 78 ]; then
if [ -n "$s" ] && [ ! -d "/proc/$m" ]; then systemctl reset-failed ${w.unit}; systemctl start ${w.unit}; else load; fi >/dev/null 2>&1; fi
rm -rf "$t"; [ -z "$bad" ] || exit 79
exit "$1"; }
m=; s=
trap 'fail 1' HUP INT TERM
{ ${join(steps.map((s) => s.change), sh` && `)}; } || fail 1
${testCmd(w)} >"$t/out" 2>&1 || { cat "$t/out" >&2; fail 77; }
load >"$t/out" 2>&1 || { cat "$t/out" >&2; fail 78; }
trap '' HUP INT TERM
${done.length ? join(done, nl) : sh``}
rm -rf "$t"; echo "idle=$idle"`;
	const r = await h.run(script, { sudo: true, stdin: content, timeout: 120_000 }).catch((e: unknown) => {
		if (e instanceof ApiError && (e.code === 'unreachable' || e.code === 'remote')) throw new ApiError(e.code, `${e.message} The change may have been made or not. Look again before you repeat it.`);
		throw e;
	});
	if (r.code === 0) return !r.out.includes('idle=1');
	const why = r.err.trim().slice(-3000);
	if (r.code === 76) throw new ApiError('conflict', why);
	if (r.code === 77) throw new ApiError('conflict', `${w.title} does not accept this, so nothing was changed.\n${why}`);
	if (r.code === 78) throw new ApiError('conflict', `${w.title} could not load this, so the change was undone.\n${why}`);
	if (r.code === 79) throw new ApiError('remote', `The change failed, and not every file could be put back. The old ones start with .wyvern- in the folder they were in.\n${why}`);
	throw new ApiError('remote', why || 'The change failed and was undone.');
}

export async function testConfig(h: Host, id: WebKind): Promise<string> {
	const w = await find(h, id);
	const r = await h.run(testCmd(w), { sudo: true });
	if (r.code !== 0) throw new ApiError('conflict', (r.err || r.out).trim().slice(-3000) || `${w.title} does not accept its config.`);
	return `${w.title} accepts its config.`;
}

const realPath = async (h: Host, file: string) => (await h.ok(sh`readlink -f -- ${file}`, { sudo: true })).replace(/\n$/, '');

export const saveSite = (h: Host, id: WebKind, file: string, content: string, hash: string) =>
	inTurn(h, async () => {
		const { w, site } = await findSite(h, id, file);
		if (!/^[0-9a-f]{64}$/.test(hash)) throw new ApiError('bad-request', 'Open the file first.');
		return change(h, w, [overwrite(w, await realPath(h, site.file), hash)], content);
	});

export const toggleSite = (h: Host, id: WebKind, file: string, on: boolean) =>
	inTurn(h, async () => {
		const { w, site } = await findSite(h, id, file);
		if (site.enabled === on) return w.running;
		if (!site.canToggle) throw new ApiError('unsupported', 'This file is always in use. Edit it instead.');
		const place = w.places.find((p) => p.style === 'links' && file.startsWith(`${p.available}/`));
		if (place?.style === 'links') return change(h, w, on ? [link(file, `${place.enabled}/${baseName(file)}`)] : w.links.get(file)!.map((l) => hide(w, l)));
		return change(h, w, [rename(file, on ? file.slice(0, -OFF.length) : file + OFF)]);
	});

export const removeSite = (h: Host, id: WebKind, file: string) =>
	inTurn(h, async () => {
		const { w, site } = await findSite(h, id, file);
		if (site.main) throw new ApiError('unsupported', `This is the main config of ${w.title}. Edit it instead.`);
		return change(h, w, [...(w.links.get(file) ?? []), file].map((f) => hide(w, f)));
	});

/** Gives a web server that reads a single file, as OpenResty does at first, a folder for site files. */
export const setupSites = (h: Host, id: WebKind) =>
	inTurn(h, async () => {
		const w = await find(h, id);
		if (w.canCreate) return w.running;
		const { setup, title } = kinds[id];
		// the scan may have seen none or only the start of it
		const text = await h.ok(sh`cat -- ${w.config}`, { sudo: true });
		const next = setup.into(text);
		if (!next || !text.trim()) throw new ApiError('unsupported', `The main config of ${title} has a form Wyvern does not know. Add an include for a folder of sites yourself.`);
		const dir = `${w.base}/${setup.dir}`;
		return change(h, w, [{ change: sh`mkdir -p -- ${dir}`, undo: sh`true` }, overwrite(w, await realPath(h, w.config), sha256(text))], next);
	});

export function siteConfig(id: WebKind, s: NewSite): string {
	const names = s.names.join(' ');
	const folder = s.type === 'folder';
	if (id === 'caddy') return `${s.names.join(', ')} {\n${folder ? `\troot * ${s.target}\n\tfile_server` : `\treverse_proxy ${s.target}`}\n}\n`;
	if (id === 'apache') {
		const [first, ...others] = s.names;
		const content = folder
			? `\tDocumentRoot ${s.target}\n\t<Directory ${s.target}>\n\t\tRequire all granted\n\t</Directory>`
			: `\tProxyPreserveHost On\n\tProxyPass / ${s.target}/ upgrade=websocket\n\tProxyPassReverse / ${s.target}/`;
		return `<VirtualHost *:80>\n\tServerName ${first}\n${others.length ? `\tServerAlias ${others.join(' ')}\n` : ''}${content}\n</VirtualHost>\n`;
	}
	const content = folder
		? `	root ${s.target};
	index index.html;

	location / {
		try_files $uri $uri/ =404;
	}`
		: `	location / {
		proxy_pass ${s.target};
		proxy_http_version 1.1;
		proxy_set_header Host $host;
		proxy_set_header X-Real-IP $remote_addr;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
		proxy_set_header Upgrade $http_upgrade;
		proxy_set_header Connection "upgrade";
	}`;
	return `server {\n\tlisten 80;\n\tlisten [::]:80;\n\tserver_name ${names};\n\n${content}\n}\n`;
}

export const createSite = (h: Host, id: WebKind, s: NewSite) =>
	inTurn(h, async () => {
		const w = await find(h, id);
		const place = w.places.find((p) => p.style === 'links') ?? w.places[0];
		if (!place) throw new ApiError('unsupported', `${w.title} has no folder for sites yet.`);
		const taken = w.sites.find((x) => x.enabled && x.names.some((n) => s.names.includes(n)));
		if (taken) throw new ApiError('conflict', `${taken.names.find((n) => s.names.includes(n))} is already served by ${taken.file}.`);
		const name = `${s.names[0]!.replace(/^\*/, '_')}${place.ext}`;
		const file = `${place.style === 'links' ? place.available : place.dir}/${name}`;
		const steps: Step[] = [];
		if (s.type === 'folder') {
			const me = (await h.ok(sh`id -un`)).trim();
			steps.push({
				change: sh`{ [ -d ${s.target} ] || { mkdir -p -- ${s.target} && : > "$t/made" && chown -h -- ${me} ${s.target}; }; }`,
				undo: sh`[ ! -e "$t/made" ] || rmdir -- ${s.target}`,
			});
		} else if (w.bin.endsWith('/apache2')) {
			steps.push({
				change: sh`for x in proxy proxy_http; do [ -e "/etc/apache2/mods-enabled/$x.load" ] || { echo "$x" >> "$t/mods" && a2enmod -q "$x"; } || break; done && [ -e /etc/apache2/mods-enabled/proxy_http.load ]`,
				undo: sh`[ ! -e "$t/mods" ] || a2dismod -q -f $(cat "$t/mods")`,
			});
		}
		steps.push(add(w, file));
		if (place.style === 'links') steps.push(link(file, `${place.enabled}/${name}`));
		return change(h, w, steps, siteConfig(id, s));
	});

// ---- installing ----

type Offer = Exclude<WebKind, 'openresty'>; // its packages come from a source of its own
const offers = ['nginx', 'caddy', 'apache'] as const satisfies Offer[];
const apacheNames: Record<PackageManager, { pkg: string; unit: string }> = {
	apt: { pkg: 'apache2', unit: 'apache2' },
	dnf: { pkg: 'httpd', unit: 'httpd' },
	pacman: { pkg: 'apache', unit: 'httpd' },
	apk: { pkg: 'apache2', unit: 'apache2' },
	zypper: { pkg: 'apache2', unit: 'apache2' },
};
const installPkg: Record<PackageManager, (name: string) => Cmd> = {
	apt: (n) => sh`export DEBIAN_FRONTEND=noninteractive; apt-get update; apt-get -y -o Dpkg::Use-Pty=0 install ${n}`,
	dnf: (n) => sh`dnf -y install ${n}`,
	// a newer list with older packages around it is how Arch systems break
	pacman: (n) => sh`pacman -S --needed --noconfirm ${n} || { echo 'If the package was not found, install the updates under System first.'; false; }`,
	apk: (n) => sh`apk add ${n}`,
	zypper: (n) => sh`zypper -n install ${n}`,
};

export async function installOptions(h: Host): Promise<WebInstall> {
	await h.ready();
	manager(h);
	const [found, ports, firewalld] = await Promise.all([scan(h), listListeners(h), h.run(sh`command -v firewall-cmd`)]);
	const taken = new Map(ports.filter((l) => l.proto.startsWith('tcp') && (l.port === 80 || l.port === 443)).map((l) => [l.port, l.process]));
	return {
		offers: offers.map((id) => ({ id, title: kinds[id].title, installed: found.some((w) => w.id === id) })),
		taken: [...taken].map(([port, process]) => ({ port, process })),
		firewall: h.caps?.ufw === true || firewalld.code === 0,
	};
}

/** Installs a web server, starts it now and at every boot, and opens its ports if asked to. */
export async function installCmd(h: Host, id: Offer, firewall: boolean): Promise<Cmd> {
	await h.ready();
	const pm = manager(h);
	if ((await scan(h)).some((w) => w.id === id)) throw new ApiError('conflict', `${kinds[id].title} is already installed on ${h.target.name}.`);
	const { pkg, unit } = id === 'apache' ? apacheNames[pm] : { pkg: id, unit: id };
	const open = firewall
		? sh`if command -v ufw >/dev/null; then ufw allow 80/tcp && ufw allow 443/tcp
elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --permanent --add-service=http --add-service=https && firewall-cmd --reload; fi || exit`
		: sh``;
	return detached(sh`( ${installPkg[pm](pkg)} ) || exit
${open}
if [ -d /run/systemd/system ]; then
systemctl enable ${unit}; systemctl reset-failed ${unit} 2>/dev/null
systemctl start ${unit} || { echo; echo ${`${kinds[id].title} is installed but did not start. Another program may be using its port.`}; journalctl -u ${unit} -n 5 -o cat --no-pager; exit 1; }
elif command -v rc-service >/dev/null; then rc-update add ${unit} default; rc-service ${unit} start || exit
else echo ${`${kinds[id].title} is installed. This system has no service manager, so start it yourself.`}; exit; fi
echo; echo ${`${kinds[id].title} is running and starts at every boot.`}`);
}

/** Certbot edits the config itself and has its own test and rollback. */
export async function certificateCmd(h: Host, id: WebKind, file: string, email: string): Promise<{ cmd: Cmd; names: string[] }> {
	const { w, site } = await findSite(h, id, file);
	if (!w.certbot) throw new ApiError('unsupported', w.id === 'caddy' ? 'Caddy gets certificates by itself.' : `Certbot is not installed on ${h.target.name}.`);
	const names = site.names.filter((n) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(n));
	if (!site.enabled || !names.length) throw new ApiError('bad-request', 'Only a site that is on and has a public name can get a certificate.');
	const plugin = w.id === 'apache' ? ['--apache'] : w.id === 'openresty' ? ['--nginx', '--nginx-server-root', w.base, '--nginx-ctl', w.bin] : ['--nginx'];
	return { cmd: sh`certbot run ${plugin} --non-interactive --agree-tos --redirect -m ${email} ${names.flatMap((n) => ['-d', n])}`, names };
}

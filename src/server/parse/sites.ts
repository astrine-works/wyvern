/** What a config file says about the sites in it. Enough to recognise them, not to judge the config. */
export interface SiteFacts {
	/** Site blocks in the file. */
	blocks: number;
	names: string[];
	roots: string[];
	upstreams: string[];
	tls: boolean;
}
interface Directive {
	words: string[];
	/** Names of the blocks around it, outermost first. */
	within: string[];
}

/** Past the end of an OpenResty Lua block, whose braces and quotes follow Lua's rules. */
function skipLua(text: string, start: number): number {
	let depth = 1;
	for (let i = start; i < text.length; i++) {
		const c = text[i]!;
		if (c === '-' && text[i + 1] === '-') {
			const end = text.startsWith('--[[', i) ? text.indexOf(']]', i) : text.indexOf('\n', i);
			if (end < 0) return text.length;
			i = end;
		} else if (c === '"' || c === "'") {
			for (i++; i < text.length && text[i] !== c && text[i] !== '\n'; i++) if (text[i] === '\\') i++;
		} else if (c === '{') depth++;
		else if (c === '}' && --depth === 0) return i + 1;
	}
	return text.length;
}

/** No real config nests deeper. A hostile one could, to use up the panel's memory. */
const MAX_DEPTH = 50;

export function nginxDirectives(text: string): Directive[] {
	const out: Directive[] = [];
	const word = /(?:\\.|\$\{[^}]*\}|[^\s;{}\\])+/y;
	let within: string[] = [];
	let words: string[] = [];
	for (let i = 0; i < text.length; ) {
		const c = text[i]!;
		if (/\s/.test(c)) i++;
		else if (c === '#') {
			const end = text.indexOf('\n', i);
			i = end < 0 ? text.length : end;
		} else if (c === ';' || c === '{') {
			if (words.length) out.push({ words, within });
			i++;
			if (c === '{') {
				if (words[0]?.endsWith('_by_lua_block')) i = skipLua(text, i);
				else if (within.length === MAX_DEPTH) return out;
				else within = [...within, words[0] ?? ''];
			}
			words = [];
		} else if (c === '}') {
			within = within.slice(0, -1);
			words = [];
			i++;
		} else if (c === '"' || c === "'") {
			let quoted = '';
			for (i++; i < text.length && text[i] !== c; i++) quoted += text[i] === '\\' ? (text[++i] ?? '') : text[i];
			words.push(quoted);
			i++;
		} else {
			word.lastIndex = i;
			const found = word.exec(text)?.[0] ?? c;
			words.push(found);
			i += found.length;
		}
	}
	return out;
}

const unique = (list: string[]) => [...new Set(list.filter(Boolean))];

export function nginxFacts(text: string): SiteFacts {
	const all = nginxDirectives(text);
	const inServer = all.filter((d) => d.within.includes('server'));
	const args = (name: string) => inServer.filter((d) => d.words[0] === name).map((d) => d.words.slice(1));
	return {
		// a server inside "upstream" is a backend, and "stream" has servers that are not websites
		blocks: all.filter((d) => d.words.length === 1 && d.words[0] === 'server' && !d.within.includes('stream') && !d.within.includes('upstream')).length,
		names: unique(args('server_name').flat()).filter((n) => n !== '_'),
		roots: unique(args('root').map((a) => a[0] ?? '')),
		upstreams: unique(['proxy_pass', 'fastcgi_pass', 'uwsgi_pass', 'grpc_pass'].flatMap(args).map((a) => a[0] ?? '')),
		tls: args('listen').some((a) => a.includes('ssl')) || args('ssl_certificate').length > 0,
	};
}
/** Files that the http block of the main config pulls in. */
export const nginxIncludes = (text: string) => nginxDirectives(text).flatMap((d) => (d.words[0] === 'include' && d.within.join() === 'http' ? (d.words[1] ?? []) : []));

export function apacheFacts(text: string): SiteFacts {
	const lines = text.replace(/\\\n/g, ' ').split('\n').map((l) => l.trim());
	const args = (name: string) => lines.flatMap((l) => new RegExp(`^${name}\\s+([^\\n]*)$`, 'i').exec(l)?.[1] ?? []).map((v) => (v.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^"(.*)"$/, '$1')));
	const hosts = lines.filter((l) => /^<VirtualHost\s/i.test(l));
	return {
		blocks: hosts.length,
		names: unique([...args('ServerName').map((a) => (a[0] ?? '').replace(/^https?:\/\/|:\d+$/g, '')), ...args('ServerAlias').flat()]),
		roots: unique(args('DocumentRoot').map((a) => a[0] ?? '')),
		upstreams: unique(args('ProxyPass').map((a) => a[1] ?? '')).filter((u) => u !== '!'),
		tls: args('SSLEngine').some((a) => a[0]?.toLowerCase() === 'on') || args('SSLCertificateFile').length > 0,
	};
}
export const apacheIncludes = (text: string) => text.split('\n').flatMap((l) => /^\s*Include(?:Optional)?\s+"?([^"\s]+)/i.exec(l)?.[1] ?? []);

/** Caddy reads line by line. A block opens with a brace at the end of a line. */
export function caddyFacts(text: string): SiteFacts {
	const names: string[] = [];
	const roots: string[] = [];
	const upstreams: string[] = [];
	let blocks = 0;
	let depth = 0;
	let site = false;
	let bare = false; // the only site of a file may go without braces: the rest of the file is its content
	let header: string[] = [];
	for (const raw of text.split('\n')) {
		const line = raw.replace(/(^|\s)#[^\n]*$/, '').trim();
		if (!line) continue;
		const opens = /(^|\s)\{$/.test(line);
		const words = (opens ? line.slice(0, -1) : line).split(/[\s,]+/).filter(Boolean);
		if (line === '}') {
			depth--;
			continue;
		}
		if (depth === 0 && !bare) {
			if (words[0] === 'import') continue;
			header.push(...words);
			if (!opens && line.endsWith(',')) continue; // the addresses go on
			site = header.length > 0 && !/^[(&]/.test(header[0]!);
			if (site) {
				blocks++;
				names.push(...header);
			}
			header = [];
			if (opens) depth++;
			else bare = true;
			continue;
		}
		if (site) {
			const args = words.slice(1).filter((w) => !/^[*@/]/.test(w) || words[0] === 'root');
			if (words[0] === 'root') roots.push(args.filter((w) => w !== '*').at(-1) ?? '');
			if (words[0] === 'reverse_proxy' || words[0] === 'php_fastcgi') upstreams.push(...args);
			if (words[0] === 'to') upstreams.push(...args);
		}
		if (opens) depth++;
	}
	const plain = (n: string) => /^http:\/\/|^[^/]*:80$|^:\d+$/.test(n);
	return { blocks, names: unique(names), roots: unique(roots), upstreams: unique(upstreams), tls: names.some((n) => !plain(n)) };
}
export const caddyImports = (text: string) => text.split('\n').flatMap((l) => /^import\s+(\S*[*/]\S*)/.exec(l.trim())?.[1] ?? []);

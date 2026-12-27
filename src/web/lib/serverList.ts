export interface ListedServer {
	name: string;
	host: string;
	port: number;
	user: string | null; // null when the line names none
	tags: string[];
}

const address = /^(?:([^@\s]+)@)?(?:\[([0-9a-f:.]+)\]|([0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*)|([^\s:[\]@]+))(?::(\d{1,5}))?$/i;
const looksLikeAddress = (w: string) => /@|^\[|:|^\d+(\.\d+){3}$/.test(w);
const tagged = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}_.:-]+/gu, '-').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 32);

/**
 * Reads servers from pasted text, one per line, in the shapes people already have:
 * "root@10.0.0.1:2222", "web-1 10.0.0.1 #web", "web-1,10.0.0.1,22,root", an ssh command, and the INI
 * inventory of Ansible, where groups become tags.
 */
export function parseServerList(text: string): { servers: ListedServer[]; problems: string[] } {
	const servers: ListedServer[] = [];
	const problems: string[] = [];
	let group: string | null = null;
	let skipping = false; // inside a section that lists no servers
	for (const [i, raw] of text.split('\n').entries()) {
		const line = raw.trim();
		if (!line || /^[#;]/.test(line) || /^(name|host|hostname|address|ip)[,;\t][^\d]*$/i.test(line)) continue; // comments and CSV titles
		const header = /^\[([^\]:]+)(:\w+)?\]$/.exec(line);
		if (header) {
			skipping = header[2] !== undefined;
			group = ['all', 'ungrouped'].includes(header[1]!) ? null : tagged(header[1]!);
			continue;
		}
		if (skipping) continue;

		const words: string[] = [];
		const tags = group ? [group] : [];
		const named = new Map<string, string>();
		for (const word of line.replace(/^ssh\s+/, '').replace(/(^|\s)-p\s*(\d+)/, '$1port=$2').split(/[\s,;|]+/)) {
			const pair = /^(?:ansible_)?(?:ssh_)?(host|port|user|name)=["']?(.+?)["']?$/.exec(word);
			if (pair) named.set(pair[1]!, pair[2]!);
			else if (word.startsWith('#')) tags.push(tagged(word.slice(1)));
			else if (word && !word.includes('=')) words.push(word);
		}
		const obvious = words.findIndex(looksLikeAddress);
		const place = named.get('host') ?? words.splice(obvious >= 0 ? obvious : Math.min(1, words.length - 1), 1)[0]; // else "name address"
		const m = address.exec(place ?? '');
		const number = words.findIndex((w) => /^\d{1,5}$/.test(w));
		const port = Number(m?.[5] ?? named.get('port') ?? (number >= 0 ? words.splice(number, 1)[0] : 22));
		if (!m || port < 1 || port > 65535) {
			problems.push(`Line ${i + 1}: ${line.slice(0, 80)}`);
			continue;
		}
		const host = (m[2] ?? m[3] ?? m[4])!;
		const name = named.get('name') ?? words.shift() ?? host;
		servers.push({ name, host, port, user: m[1] ?? named.get('user') ?? words.shift() ?? null, tags: [...new Set(tags.filter(Boolean))] });
	}
	return { servers, problems };
}

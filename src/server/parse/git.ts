import type { ChangedFile, FoundRepo, GitBranch, GitCommit, RepoStatus } from '../../shared/api.ts';

/** Separates fields inside one line. Git writes it for %x1f and no name or subject contains it. */
const FIELD = '\x1f';

/** Remotes can carry a password or token, which has no business in a browser or a log. */
export const cleanRemote = (url: string) => scrub(url).replace(/^(ssh:\/\/[^:/@\s]+):\S*@/i, '$1@');
/**
 * For text around URLs. A password can hold any character, so everything up to the last @ goes.
 * Word by word, since the text comes from a server and one expression for all of it would take
 * hours for a few megabytes of "http://http://".
 */
export const scrub = (text: string) =>
	text.replace(/[^\s'"]+/g, (word) => {
		const at = word.lastIndexOf('@');
		const scheme = at < 0 ? null : /\b(?:https?|git|ftps?):\/\//i.exec(word);
		const start = scheme ? scheme.index + scheme[0].length : 0;
		return scheme && at >= start ? word.slice(0, start) + word.slice(at + 1) : word;
	});

/** "owner/name" when the remote is a repo on the given host. */
export function slugOf(remote: string, host: string): string | null {
	const m = /^(?:(?:https?|ssh|git):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/|(?:[^/@]+@)?([^/:]+):)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(remote);
	return m && (m[1] ?? m[2])!.toLowerCase() === host ? m[3]! : null;
}

const commit = (line: string): GitCommit | null => {
	const [hash, when, author, ...subject] = line.split(FIELD);
	return hash && when ? { hash, when: Number(when) * 1000, author: author ?? '', subject: subject.join(' ') } : null;
};
export const parseCommits = (text: string): GitCommit[] => text.split('\n').flatMap((l) => commit(l) ?? []);

const busy: Record<string, string> = {
	'rebase-merge': 'rebase',
	'rebase-apply': 'rebase',
	MERGE_HEAD: 'merge',
	CHERRY_PICK_HEAD: 'cherry-pick',
	REVERT_HEAD: 'revert',
};

/** Reads what statusCmd prints: four fixed lines, then `git status --porcelain=v2 --branch`. */
export function parseStatus(text: string, host: string): Omit<RepoStatus, 'owner'> {
	const [remote = '', last = '', state = '', fetched = '', ...rest] = text.split('\n');
	const head = new Map<string, string>();
	let changed = 0;
	let conflicts = 0;
	for (const line of rest) {
		const m = /^# (\S+) (.*)$/.exec(line);
		if (m) head.set(m[1]!, m[2]!);
		else if (line) changed++;
		if (line.startsWith('u ')) conflicts++;
	}
	const branch = head.get('branch.head') ?? null;
	const [, ahead, behind] = /^\+(\d+) -(\d+)$/.exec(head.get('branch.ab') ?? '') ?? [];
	return {
		branch: branch === '(detached)' ? null : branch,
		upstream: head.get('branch.upstream') ?? null,
		ahead: Number(ahead ?? 0),
		behind: Number(behind ?? 0),
		changed,
		conflicts,
		busy: busy[state] ?? null,
		remote: cleanRemote(remote) || null,
		github: slugOf(remote, host),
		last: commit(last),
		fetched: Number(fetched) * 1000 || null,
	};
}

export function parseBranches(text: string): GitBranch[] {
	const all = text.split('\n').flatMap((line) => {
		const [ref, when, upstream, head, symref] = line.split(FIELD);
		const m = /^refs\/(heads|remotes)\/(.+)$/.exec(ref ?? '');
		if (!m || symref) return [];
		return { name: m[2]!, remote: m[1] === 'remotes', current: head === '*', upstream: upstream || null, when: Number(when) * 1000 };
	});
	// a remote branch that is checked out already is not a second choice
	const local = new Set(all.filter((b) => !b.remote).flatMap((b) => [b.name, b.upstream]));
	return all.filter((b) => !b.remote || !(local.has(b.name) || local.has(b.name.slice(b.name.indexOf('/') + 1))));
}

/** `git status --porcelain=v1 -z`. A list that was cut off ends in half an entry, which is dropped. */
export function parseChanges(text: string): ChangedFile[] {
	const parts = text.split('\0');
	parts.pop();
	const out: ChangedFile[] = [];
	for (let i = 0; i < parts.length; i++) {
		const code = parts[i]!.slice(0, 2);
		const path = parts[i]!.slice(3);
		const from = /[RC]/.test(code) ? parts[++i] : undefined;
		const kind = /^(DD|AU|UD|UA|DU|AA|UU)$/.test(code) ? 'conflict' : code === '??' || code.includes('A') ? 'added' : code.includes('R') ? 'renamed' : code.includes('D') ? 'deleted' : 'modified';
		out.push({ path, from: from ?? null, kind });
	}
	return out;
}

export function parseFound(text: string): FoundRepo[] {
	const parts = text.split('\0');
	const out: FoundRepo[] = [];
	for (let i = 0; i + 2 < parts.length; i += 3) out.push({ path: parts[i]!, branch: parts[i + 1]! || null, remote: cleanRemote(parts[i + 2]!) || null });
	return out.sort((a, b) => a.path.localeCompare(b.path));
}

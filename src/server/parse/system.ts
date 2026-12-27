import type { Account, Cron } from '../../shared/api.ts';
import { sh } from '../ssh/sh.ts';

export const accountsCmd = sh`echo @passwd; getent passwd 2>/dev/null || cat /etc/passwd; echo @group; getent group 2>/dev/null || cat /etc/group`;

const MAX_ACCOUNTS = 5_000;
const MAX_GROUPS = 200;

/** Limited, since every account times every group is more than the panel's memory if a server makes them up. */
export function parseAccounts(passwd: string, group: string): Account[] {
	const byMember = new Map<string, string[]>();
	const byGid = new Map<number, string[]>();
	const add = <K>(to: Map<K, string[]>, key: K, name: string) => {
		const held = to.get(key);
		if (!held) to.set(key, [name]);
		else if (held.length < MAX_GROUPS) held.push(name);
	};
	for (const l of group.split('\n')) {
		const [name, , gid, members] = l.split(':');
		if (!name || !gid) continue;
		add(byGid, Number(gid), name);
		for (const m of (members ?? '').split(',')) add(byMember, m, name);
	}
	return passwd.split('\n', MAX_ACCOUNTS).flatMap((l) => {
		const f = l.split(':');
		if (f.length < 7) return [];
		const [name, , uid, gid, gecos, home, shell] = f as [string, string, string, string, string, string, string];
		return [
			{
				name,
				uid: Number(uid),
				gid: Number(gid),
				gecos: gecos.slice(0, 200).replace(/,+$/, ''),
				home,
				shell,
				groups: [...new Set([...(byGid.get(Number(gid)) ?? []), ...(byMember.get(name) ?? [])])],
			},
		];
	});
}

export const cronCmd = sh`for f in /etc/crontab /etc/cron.d/*; do [ -f "$f" ] && [ -r "$f" ] && awk '{ print FILENAME "\t" $0 }' "$f"; done; true`;

export function parseCron(text: string): Cron[] {
	return text.split('\n').flatMap((l) => {
		const at = l.indexOf('\t');
		const line = l.slice(at + 1).trim();
		return at > 0 && /^(@\w+|[\d*,/-]+(\s+\S+){4})\s/.test(line) ? [{ source: l.slice(0, at), line }] : [];
	});
}

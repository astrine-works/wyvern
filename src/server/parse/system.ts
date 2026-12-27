import type { Account, Cron } from '../../shared/api.ts';
import { sh } from '../ssh/sh.ts';

export const accountsCmd = sh`echo @passwd; getent passwd 2>/dev/null || cat /etc/passwd; echo @group; getent group 2>/dev/null || cat /etc/group`;

export function parseAccounts(passwd: string, group: string): Account[] {
	const groups = group.split('\n').flatMap((l) => {
		const [name, , gid, members] = l.split(':');
		return name && gid ? [{ name, gid: Number(gid), members: (members ?? '').split(',') }] : [];
	});
	return passwd.split('\n').flatMap((l) => {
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
				groups: groups.filter((g) => g.gid === Number(gid) || g.members.includes(name)).map((g) => g.name),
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

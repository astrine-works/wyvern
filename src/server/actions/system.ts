import type { Firewall, SystemInfo, Update } from '../../shared/api.ts';
import { ApiError } from '../errors.ts';
import { sections } from '../parse/metrics.ts';
import { parseUfw } from '../parse/network.ts';
import { parseTimers, timersCmd } from '../parse/services.ts';
import { accountsCmd, cronCmd, parseAccounts, parseCron } from '../parse/system.ts';
import { applyUpdatesCmd, listUpdatesCmd, parseUpdates } from '../parse/updates.ts';
import type { Host } from '../ssh/host.ts';
import { type Cmd, sh } from '../ssh/sh.ts';

/** Returns once the command is accepted; the server goes away a second later. */
export async function power(h: Host, action: 'reboot' | 'poweroff') {
	const go = sh`sleep 1; if [ -d /run/systemd/system ]; then systemctl ${action}; else ${action}; fi`;
	await h.ok(sh`setsid sh -c ${go.toString()} </dev/null >/dev/null 2>&1 &`, { sudo: true });
}

export async function systemInfo(h: Host): Promise<SystemInfo> {
	await h.ready();
	const systemd = h.caps?.init === 'systemd';
	const [accounts, cron, timers, crontab] = await Promise.all([
		h.ok(accountsCmd),
		h.ok(cronCmd),
		systemd ? h.ok(timersCmd) : '',
		h.caps?.crontab ? h.run(sh`crontab -l`) : null,
	]);
	const s = sections(accounts);
	return {
		accounts: parseAccounts(s.passwd ?? '', s.group ?? ''),
		cron: parseCron(cron),
		timers: parseTimers(timers),
		crontab: crontab?.code === 0 ? crontab.out : '', // exits 1 when there is none
	};
}
export async function saveCrontab(h: Host, text: string) {
	if (!h.caps?.crontab) throw new ApiError('unsupported', `${h.target.name} has no crontab command.`);
	await h.ok(sh`crontab -`, { stdin: text === '' || text.endsWith('\n') ? text : `${text}\n` });
}

export function manager(h: Host) {
	if (!h.caps?.pkg) throw new ApiError('unsupported', `Wyvern does not know the package manager on ${h.target.name}.`);
	return h.caps.pkg;
}
export async function listUpdates(h: Host): Promise<Update[]> {
	await h.ready();
	const pkg = manager(h);
	return parseUpdates(pkg, await h.ok(listUpdatesCmd[pkg], { timeout: 120_000 }));
}

export const upgradeCmd = (h: Host) => detached(applyUpdatesCmd[manager(h)]);
/**
 * For package managers: runs in its own session with its output in a file, so losing the
 * connection halfway cannot kill it and leave packages half configured.
 */
export function detached(cmd: Cmd): Cmd {
	// a subshell, so that an exit in the command does not keep its code from being written
	const work = sh`( ${cmd}
) >"$1/log" 2>&1; echo $? >"$1/tmp"; mv "$1/tmp" "$1/code"`;
	return sh`d=$(mktemp -d /var/tmp/wyvern-job.XXXXXX) || exit 1
: >"$d/log"
setsid sh -c ${work.toString()} sh "$d" </dev/null >/dev/null 2>&1 &
tail -n +1 -f "$d/log" & t=$!
while [ ! -s "$d/code" ]; do sleep 1; done
sleep 1; kill $t
c=$(cat "$d/code"); rm -rf "$d"; exit $c`;
}

// ---- firewall ----

const needUfw = (h: Host) => {
	if (!h.caps?.ufw) throw new ApiError('unsupported', `ufw is not installed on ${h.target.name}.`);
};
export async function firewall(h: Host): Promise<Firewall> {
	needUfw(h);
	return parseUfw(await h.ok(sh`ufw status numbered`, { sudo: true }));
}
export async function addRule(h: Host, r: { action: 'allow' | 'deny' | 'reject' | 'limit'; port: string; proto: 'any' | 'tcp' | 'udp'; from: string | null }) {
	needUfw(h);
	const proto = r.proto === 'any' ? sh`` : sh`proto ${r.proto}`;
	await h.ok(sh`ufw ${r.action} ${proto} from ${r.from ?? 'any'} to any port ${r.port}`, { sudo: true });
}
/** Rule numbers shift when rules change, so the rule must still read the same. */
export async function deleteRule(h: Host, rule: Firewall['rules'][number]) {
	const now = (await firewall(h)).rules.find((r) => r.n === rule.n);
	if (!now || now.to !== rule.to || now.action !== rule.action || now.from !== rule.from) {
		throw new ApiError('conflict', 'The rules have changed. Look at the list again.');
	}
	await h.ok(sh`ufw --force delete ${rule.n}`, { sudo: true });
}
/** Turning the firewall on first allows the SSH port this connection arrived on. */
export async function setFirewall(h: Host, on: boolean) {
	needUfw(h);
	if (!on) return void (await h.ok(sh`ufw disable`, { sudo: true }));
	const port = Number((await h.ok(sh`echo "$SSH_CONNECTION"`)).trim().split(' ')[3]);
	if (!port) throw new ApiError('remote', 'Could not tell which port SSH uses, so the firewall was left alone.');
	await h.ok(sh`ufw allow ${port}/tcp && ufw --force enable`, { sudo: true });
}

/**
 * The only way to build a remote command. `sh` quotes every interpolated value, and the
 * connection engine accepts nothing but a `Cmd`, so an unquoted argument does not type-check.
 */
export class Cmd {
	readonly #text: string;
	constructor(text: string) {
		this.#text = text;
	}
	toString() {
		return this.#text;
	}
}

type Arg = string | number | Cmd | readonly (string | number)[];

/**
 * Safe in sh, bash, zsh and fish: backslashes leave the quotes because fish interprets
 * them inside single quotes.
 */
export function quote(value: string | number): string {
	const s = String(value);
	if (s.includes('\0')) throw new TypeError('a remote argument cannot contain a NUL byte');
	if (/^[A-Za-z0-9_@%+:,./-]+$/.test(s)) return s;
	return `'${s.replace(/['\\]/g, (c) => `'\\${c}'`)}'`;
}

const part = (a: Arg) => (a instanceof Cmd ? a.toString() : typeof a === 'object' ? a.map(quote).join(' ') : quote(a));

/** Raw template text, so `\n` reaches the remote printf as written. */
export const sh = (strings: TemplateStringsArray, ...args: Arg[]): Cmd =>
	new Cmd(strings.raw.reduce((out, s, i) => out + part(args[i - 1]!) + s));

const prelude = 'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"; export PATH; ';

/** Login shells differ (fish, csh); everything Wyvern writes runs under sh. */
export const inSh = (cmd: Cmd, opts: { locale?: boolean } = {}) =>
	sh`sh -c ${prelude + (opts.locale ? '' : 'LC_ALL=C; export LC_ALL; ') + cmd}`;

/**
 * sshd does not signal a process when its channel closes, so a quiet `journalctl -f` would
 * outlive the browser tab. This runs a command, with no stdin of its own, in its own process
 * group and ends the group when the channel's stdin closes.
 */
export const untilStdinCloses = (cmd: Cmd) => sh`exec 3<&0
setsid sh -c ${cmd.toString()} </dev/null 3<&- & p=$!
{ cat <&3 >/dev/null; kill -TERM -$p; } >/dev/null 2>&1 & w=$!
exec 3<&-
wait $p; c=$?
kill $w 2>/dev/null
exit $c`;

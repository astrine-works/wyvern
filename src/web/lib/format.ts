export function bytes(n: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
	let i = 0;
	let v = n;
	while (v >= 1000 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
export const rate = (n: number | null) => (n === null ? '' : `${bytes(n)}/s`);
export const pct = (n: number | null) => (n === null ? '' : `${Math.round(n)}%`);

export function duration(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 86_400) return `${Math.floor(s / 3600)}h`;
	return `${Math.floor(s / 86_400)}d`;
}
export const ago = (ts: number) => (Date.now() - ts < 5_000 ? 'now' : `${duration(Date.now() - ts)} ago`);

/** Files can carry times that no calendar reaches. */
const at = (f: Intl.DateTimeFormat, ts: number) => (Math.abs(ts) <= 8.64e15 ? f.format(ts) : '');
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const short = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const dateTime = (ts: number) => at(full, ts);
export const shortDate = (ts: number) => at(short, ts);

export const permissions = (mode: number) =>
	[6, 3, 0]
		.map((s) => {
			const b = (mode >> s) & 7;
			return `${b & 4 ? 'r' : '-'}${b & 2 ? 'w' : '-'}${b & 1 ? 'x' : '-'}`;
		})
		.join('');
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
export const parent = (path: string) => path.replace(/\/[^/]*$/, '') || '/';

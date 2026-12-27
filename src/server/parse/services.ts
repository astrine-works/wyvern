import type { Service, Timer } from '../../shared/api.ts';
import { sh } from '../ssh/sh.ts';
import { sections } from './metrics.ts';

export const servicesCmd = sh`echo @units; systemctl list-units --type=service --all --plain --no-legend --no-pager
echo @files; systemctl list-unit-files --type=service --no-legend --no-pager`;

export function parseServices(text: string): Service[] {
	const s = sections(text);
	const enabled = new Map<string, string>();
	for (const line of (s.files ?? '').split('\n')) {
		const [unit, state] = line.trim().split(/\s+/);
		if (unit && state) enabled.set(unit, state);
	}
	const out = new Map<string, Service>();
	for (const line of (s.units ?? '').split('\n')) {
		const words = line.trim().split(/\s+/);
		if (words[0] === '●' || words[0] === '*') words.shift(); // marks failed units on some versions
		const [unit, load, active, sub] = words;
		if (!unit?.endsWith('.service') || !load || !active || !sub) continue;
		if (load === 'not-found' && active === 'inactive') continue; // only named by another unit
		out.set(unit, { unit, load, active, sub, enabled: enabled.get(unit) ?? null, description: words.slice(4).join(' ') });
	}
	for (const [unit, state] of enabled) {
		// templates cannot be started without an instance name
		if (!out.has(unit) && !unit.includes('@.')) out.set(unit, { unit, load: 'loaded', active: 'inactive', sub: 'dead', enabled: state, description: '' });
	}
	return [...out.values()].sort((a, b) => a.unit.localeCompare(b.unit));
}

export const timersCmd = sh`systemctl show '*.timer' --property=Id,Unit,NextElapseUSecRealtime,LastTriggerUSec --no-pager`;

export function parseTimers(text: string): Timer[] {
	const stamp = (v: string | undefined) => (!v || v === 'n/a' || v === '0' ? null : v);
	return text
		.split(/\n\s*\n/)
		.map((block) => new Map(block.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])))
		.filter((kv) => kv.get('Id'))
		.map((kv) => ({
			unit: kv.get('Id')!,
			activates: kv.get('Unit') ?? '',
			next: stamp(kv.get('NextElapseUSecRealtime')),
			last: stamp(kv.get('LastTriggerUSec')),
		}))
		.sort((a, b) => a.unit.localeCompare(b.unit));
}

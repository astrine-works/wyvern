import type { ServerView } from '../../shared/api.ts';
import { confirm } from '../ui/dialogs.tsx';
import { api, attempt } from './api.ts';

export type Tab = 'overview' | 'terminal' | 'files' | 'sites' | 'services' | 'processes' | 'containers' | 'logs' | 'network' | 'system';

/** Only what this server supports. */
export function tabsFor(s: ServerView): [Tab, string][] {
	if (!s.caps) return [['overview', 'Overview']];
	const tabs: [Tab, string, boolean][] = [
		['overview', 'Overview', true],
		['terminal', 'Terminal', true],
		['files', 'Files', true],
		['sites', 'Sites', true],
		['services', 'Services', s.caps.init === 'systemd'],
		['processes', 'Processes', true],
		['containers', 'Containers', s.caps.docker !== null],
		['logs', 'Logs', true],
		['network', 'Network', true],
		['system', 'System', true],
	];
	return tabs.flatMap(([t, label, on]) => (on ? [[t, label]] : []));
}

export async function powerAction(s: ServerView, action: 'reboot' | 'poweroff') {
	const reboot = action === 'reboot';
	const sure = await confirm({
		title: `${reboot ? 'Reboot' : 'Shut down'} ${s.name}?`,
		body: reboot ? 'Everything on it stops until it is back.' : 'Wyvern cannot turn it on again. You need physical access or the console of your provider.',
		action: reboot ? 'Reboot' : 'Shut down',
		danger: true,
		type: s.name,
	});
	if (sure) await attempt(() => api.post(`/servers/${s.id}/power`, { action, confirm: s.name }), `${s.name} is ${reboot ? 'rebooting' : 'shutting down'}`);
}

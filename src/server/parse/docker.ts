import type { Container, ContainerStats } from '../../shared/api.ts';

const rows = (text: string) =>
	text.split('\n').flatMap((l) => {
		if (!l.startsWith('{')) return [];
		// every value is text to docker; anything else did not come from docker
		return [Object.fromEntries(Object.entries(JSON.parse(l) as object).map(([k, v]) => [k, String(v)])) as Record<string, string>];
	});

export function parseContainers(text: string): Container[] {
	return rows(text).map((r) => {
		const labels = new Map((r.Labels ?? '').split(',').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
		return {
			id: r.ID ?? '',
			name: r.Names ?? '',
			image: r.Image ?? '',
			state: r.State ?? '',
			status: r.Status ?? '',
			ports: r.Ports ?? '',
			project: labels.get('com.docker.compose.project') ?? null,
			service: labels.get('com.docker.compose.service') ?? null,
		};
	});
}

export function parseStats(text: string): ContainerStats[] {
	return rows(text).map((r) => ({
		id: r.ID ?? '',
		cpu: r.CPUPerc ?? '',
		mem: (r.MemUsage ?? '').split(' / ')[0] ?? '',
		memPct: r.MemPerc ?? '',
		net: r.NetIO ?? '',
	}));
}

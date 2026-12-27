import type { Container, ContainerAction, ContainerStats } from '../../shared/api.ts';
import { ApiError } from '../errors.ts';
import { parseContainers, parseStats } from '../parse/docker.ts';
import type { Host } from '../ssh/host.ts';
import { type Cmd, sh } from '../ssh/sh.ts';

export function dockerSudo(h: Host): boolean {
	if (!h.caps?.docker) throw new ApiError('unsupported', `Docker is not available to ${h.target.user} on ${h.target.name}.`);
	return h.caps.docker === 'sudo';
}

export async function listContainers(h: Host): Promise<Container[]> {
	return parseContainers(await h.ok(sh`docker ps --all --no-trunc --format '{{json .}}'`, { sudo: dockerSudo(h) }));
}
export async function containerStats(h: Host): Promise<ContainerStats[]> {
	return parseStats(await h.ok(sh`docker stats --no-stream --no-trunc --format '{{json .}}'`, { sudo: dockerSudo(h) }));
}
export async function containerAction(h: Host, ids: string[], action: ContainerAction) {
	const verb = action === 'remove' ? 'rm' : action;
	await h.ok(sh`docker ${verb} -- ${ids} >/dev/null`, { sudo: dockerSudo(h), timeout: 120_000 });
}

/** Runs in a terminal, where sudo can ask for its password itself. */
export function containerShell(h: Host, id: string): Cmd {
	const inner = sh`docker exec -it ${id} sh -c 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'`;
	return dockerSudo(h) && h.caps?.sudo !== 'root' ? sh`sudo ${inner}` : inner;
}

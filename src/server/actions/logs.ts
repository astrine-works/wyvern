import type { ClientChannel } from 'ssh2';
import { ApiError } from '../errors.ts';
import type { Host } from '../ssh/host.ts';
import { sh, untilStdinCloses } from '../ssh/sh.ts';
import { dockerSudo } from './containers.ts';

export type LogSource = { kind: 'journal'; unit: string | null } | { kind: 'file'; path: string; sudo: boolean } | { kind: 'container'; id: string };

/** Follows a log until the channel closes. */
export async function followLog(h: Host, src: LogSource, lines: number): Promise<ClientChannel> {
	await h.ready();
	if (src.kind === 'journal') {
		if (!h.caps?.journal) throw new ApiError('unsupported', `${h.target.user} cannot read the journal on ${h.target.name}.`);
		const unit = src.unit ? sh`--unit=${src.unit}` : sh``;
		return h.spawn(untilStdinCloses(sh`journalctl --follow --no-pager --output=short-iso --lines=${lines} ${unit} 2>&1`), { sudo: h.caps.journal === 'sudo' });
	}
	if (src.kind === 'container') {
		return h.spawn(untilStdinCloses(sh`docker logs --follow --timestamps --tail ${lines} ${src.id} 2>&1`), { sudo: dockerSudo(h) });
	}
	// checked first: tail -F waits forever for a file it may not read
	const check = await h.run(sh`if [ -d ${src.path} ]; then exit 3; elif [ ! -e ${src.path} ]; then exit 4; elif [ ! -r ${src.path} ]; then exit 5; fi`, { sudo: src.sudo });
	if (check.code === 3) throw new ApiError('bad-request', `${src.path} is a directory.`);
	if (check.code === 5) throw new ApiError('forbidden', `${h.target.user} cannot read ${src.path}.`);
	if (check.code !== 0) throw new ApiError('not-found', `${src.path} does not exist.`);
	return h.spawn(untilStdinCloses(sh`tail -n ${lines} -F ${src.path} 2>&1`), { sudo: src.sudo });
}

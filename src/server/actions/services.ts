import type { Service, ServiceAction } from '../../shared/api.ts';
import { ApiError } from '../errors.ts';
import { parseServices, servicesCmd } from '../parse/services.ts';
import type { Host } from '../ssh/host.ts';
import { sh } from '../ssh/sh.ts';

const needSystemd = (h: Host) => {
	if (h.caps?.init !== 'systemd') throw new ApiError('unsupported', `${h.target.name} does not run systemd.`);
};

export async function listServices(h: Host): Promise<Service[]> {
	needSystemd(h);
	return parseServices(await h.ok(servicesCmd));
}

export async function serviceAction(h: Host, unit: string, action: ServiceAction) {
	needSystemd(h);
	await h.ok(sh`systemctl ${action} --no-ask-password -- ${unit}`, { sudo: true, timeout: 100_000 });
	void h.refreshFacts();
}

export async function serviceDetail(h: Host, unit: string): Promise<{ file: string; status: string }> {
	needSystemd(h);
	const [file, status] = await Promise.all([
		h.run(sh`systemctl cat --no-pager -- ${unit}`),
		h.run(sh`systemctl status --no-pager --full --lines=0 -- ${unit}`), // exits 3 for a stopped unit
	]);
	return { file: file.out || file.err, status: status.out || status.err };
}

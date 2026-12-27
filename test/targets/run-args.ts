/**
 * How test containers run, shared by the harness and scripts/fixtures.ts.
 *
 * Docker inside the target needs --privileged. That is only for a machine nobody minds losing,
 * such as a CI runner or a VM: set WYVERN_DISPOSABLE_MACHINE=1 there and nowhere else.
 *
 * NEVER add --privileged by default. systemd arms the hardware watchdog for ten minutes when it shuts down,
 * and a privileged container reaches the real one: the test for "reboot" then resets the machine
 * that runs the tests. Without it the device cgroup denies /dev/watchdog, CAP_SYS_BOOT is absent
 * and /proc/sys is read-only. The images turn both systemd watchdogs off as well.
 */
export const disposable = process.env.WYVERN_DISPOSABLE_MACHINE === '1';

export const limits = ['--memory=1g', '--memory-swap=1g', '--cpus=4', '--pids-limit=1024'];

export const systemdArgs = [
	...limits,
	'--cgroupns=private',
	'--security-opt=writable-cgroups=true',
	'--tmpfs=/run',
	'--tmpfs=/run/lock',
	'--tmpfs=/tmp:size=256m',
	'--cap-add=NET_ADMIN', // ufw, inside the container's own network namespace
	'--cap-add=SYS_NICE', // renice, for the container's own processes
	...(disposable ? ['--privileged'] : []),
];

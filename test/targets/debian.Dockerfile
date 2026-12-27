# systemd, all three sudo modes, docker, ufw, tmux and cron
FROM debian:13
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
	systemd systemd-sysv dbus openssh-server sudo tmux cron ufw iptables docker.io docker-cli busybox-static iproute2 procps less fish \
	&& rm -f /etc/machine-id && systemctl mask getty.target console-getty.service systemd-networkd-wait-online.service
RUN useradd -m -s /bin/bash nopw && echo 'nopw ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/nopw \
	&& useradd -m -s /usr/bin/fish pw && echo 'pw:sudo-secret' | chpasswd && usermod -aG sudo pw \
	&& useradd -m -s /bin/bash plain && echo 'plain:plain-secret' | chpasswd
RUN printf '[Service]\nExecStart=/bin/sleep infinity\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/demo.service \
	&& printf '[Service]\nType=oneshot\nExecStart=/bin/false\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/broken.service \
	&& systemctl enable demo.service broken.service
RUN DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends git
VOLUME /var/lib/docker
# see run-args.ts: never let systemd in here touch a hardware watchdog
RUN mkdir -p /etc/systemd/system.conf.d && printf '[Manager]\nRuntimeWatchdogSec=off\nRebootWatchdogSec=off\nKExecWatchdogSec=off\n' > /etc/systemd/system.conf.d/no-watchdog.conf
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]

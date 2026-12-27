FROM fedora:43
RUN dnf -y install systemd procps-ng iproute sudo && dnf clean all && systemctl mask getty.target console-getty.service
# see run-args.ts: never let systemd in here touch a hardware watchdog
RUN mkdir -p /etc/systemd/system.conf.d && printf '[Manager]\nRuntimeWatchdogSec=off\nRebootWatchdogSec=off\nKExecWatchdogSec=off\n' > /etc/systemd/system.conf.d/no-watchdog.conf
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]

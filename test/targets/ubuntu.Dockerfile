FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv procps iproute2 sudo && systemctl mask getty.target console-getty.service
# see run-args.ts: never let systemd in here touch a hardware watchdog
RUN mkdir -p /etc/systemd/system.conf.d && printf '[Manager]\nRuntimeWatchdogSec=off\nRebootWatchdogSec=off\nKExecWatchdogSec=off\n' > /etc/systemd/system.conf.d/no-watchdog.conf
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]

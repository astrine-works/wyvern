# Many small servers in one container: SERVERS copies of sshd on ports 2001 and up, each with a host key of its own.
FROM alpine:3.22
RUN apk add --no-cache openssh-server sudo \
	&& adduser -D -s /bin/ash ops && echo 'ops:ops-secret' | chpasswd \
	&& adduser -D -s /bin/ash other && echo 'other:other-secret' | chpasswd \
	&& printf 'ops ALL=(ALL) ALL\nother ALL=(ALL) ALL\n' > /etc/sudoers.d/test \
	&& printf 'PerSourcePenalties no\nAllowTcpForwarding yes\n' >> /etc/ssh/sshd_config
CMD ["sh", "-c", "for i in $(seq 1 ${SERVERS:-75}); do [ -f /etc/ssh/key$i ] || ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/key$i; /usr/sbin/sshd -p $((2000 + i)) -h /etc/ssh/key$i -o PidFile=none; done; exec sleep infinity"]

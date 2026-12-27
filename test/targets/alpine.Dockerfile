# no systemd, no sudo, busybox tools
FROM alpine:3.22
RUN apk add --no-cache openssh-server && ssh-keygen -A \
	&& adduser -D -s /bin/ash plain && echo 'plain:plain-secret' | chpasswd && echo 'root:root-secret' | chpasswd \
	&& sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin yes/; s/^AllowTcpForwarding.*/AllowTcpForwarding yes/' /etc/ssh/sshd_config \
	&& echo 'PerSourcePenalties no' >> /etc/ssh/sshd_config
CMD ["/usr/sbin/sshd", "-D", "-e"]

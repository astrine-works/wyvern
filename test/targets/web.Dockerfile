# nginx, Caddy, Apache and OpenResty side by side, each on its own port. Needs wyvern-test-debian.
# OpenResty's image links its logs to the terminal, which a systemd service does not have.
# The first boot would turn on caddy-api as well, and two Caddys share one control port at random.
FROM openresty/openresty:bookworm AS openresty
FROM wyvern-test-debian
RUN DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nginx caddy apache2 curl
COPY --from=openresty /usr/local/openresty /usr/local/openresty
RUN sed -i 's/80 default_server/8080 default_server/' /etc/nginx/sites-available/default \
	&& printf ':8081 {\n\trespond "caddy main"\n}\n' > /etc/caddy/Caddyfile \
	&& echo 'Listen 8082' > /etc/apache2/ports.conf && sed -i 's/\*:80/*:8082/' /etc/apache2/sites-available/*.conf && echo 'ServerName localhost' >> /etc/apache2/apache2.conf \
	&& rm -f /usr/local/openresty/nginx/conf/nginx.conf && cp /usr/local/openresty/nginx/conf/nginx.conf.default /usr/local/openresty/nginx/conf/nginx.conf \
	&& sed -i 's/listen       80;/listen       8083;/' /usr/local/openresty/nginx/conf/nginx.conf && rm -rf /usr/local/openresty/nginx/logs && mkdir /usr/local/openresty/nginx/logs \
	&& printf '[Service]\nType=forking\nPIDFile=/usr/local/openresty/nginx/logs/nginx.pid\nExecStart=/usr/local/openresty/nginx/sbin/nginx -g "daemon on; master_process on; pid logs/nginx.pid;"\nExecReload=/bin/kill -s HUP $MAINPID\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/openresty.service \
	&& systemctl enable nginx caddy apache2 openresty && systemctl mask caddy-api

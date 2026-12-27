# Configuration

## Options

| Option | Variable | Default | Meaning |
|---|---|---|---|
| `--port` | `WYVERN_PORT` | `7340` | port to listen on |
| `--host` | `WYVERN_HOST` | `127.0.0.1` | address to listen on |
| `--data-dir` | `WYVERN_DATA_DIR` | `~/.local/share/wyvern` | database and master key |
| `--public-url` | `WYVERN_PUBLIC_URL` | | the address you open in the browser |
| `--tls-cert`, `--tls-key` | `WYVERN_TLS_CERT`, `WYVERN_TLS_KEY` | | certificate and key files for HTTPS |
| `--trust-proxy` | `WYVERN_TRUST_PROXY=1` | off | a reverse proxy in front handles HTTPS |
| | `WYVERN_MASTER_KEY` | | the key that encrypts stored SSH keys, instead of a file |

`XDG_DATA_HOME` is respected.

To try Wyvern without an authenticator app, start it with `--insecure-skip-code`. Setup and login then
ask only for the password. It works only while Wyvern is reachable from its own machine alone, and has
no variable, so it cannot be left on by accident. An account made this way has no authenticator: run
`wyvern reset-password` before you start Wyvern without the option.

## Open it from other machines

The simplest safe way is an SSH tunnel, with nothing to configure:

```sh
ssh -L 7340:127.0.0.1:7340 you@panel-machine
```

Then open `http://wyvern.localhost:7340`.

Wyvern refuses to listen on another address without encryption. It also only answers to the name in
`--public-url`, which protects it from malicious websites.

### Behind a reverse proxy

```sh
wyvern --trust-proxy --public-url https://panel.example.com
```

With Caddy, this is the whole configuration:

```
panel.example.com {
	reverse_proxy 127.0.0.1:7340
}
```

With nginx, pass on the name and WebSockets, and do not buffer uploads:

```nginx
location / {
	proxy_pass http://127.0.0.1:7340;
	proxy_http_version 1.1;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
	proxy_set_header Upgrade $http_upgrade;
	proxy_set_header Connection "upgrade";
	proxy_request_buffering off;
	proxy_buffering off;
	proxy_read_timeout 1h;
	client_max_body_size 0;
}
```

Only use `--trust-proxy` when every request goes through the proxy. It makes Wyvern believe the
address in `X-Forwarded-For`.

### With its own certificate

```sh
wyvern --host 0.0.0.0 --public-url https://panel.example.com:7340 \
  --tls-cert fullchain.pem --tls-key privkey.pem
```

Restart Wyvern after renewing the certificate.

## Run it as a service

Install Wyvern, then create `/etc/systemd/system/wyvern.service`:

```ini
[Unit]
Description=Wyvern
After=network-online.target
Wants=network-online.target

[Service]
User=wyvern
ExecStart=/usr/bin/wyvern
Restart=on-failure
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
StateDirectory=wyvern
Environment=WYVERN_DATA_DIR=/var/lib/wyvern

[Install]
WantedBy=multi-user.target
```

```sh
sudo useradd --system --shell /usr/sbin/nologin wyvern
sudo systemctl enable --now wyvern
sudo journalctl -u wyvern      # the setup link is in here
```

`command -v wyvern` tells you the path if it is not `/usr/bin/wyvern`.

## Back up

```sh
wyvern backup                  # into the backups folder of the data directory
wyvern backup /mnt/usb/wyvern.db
```

This is safe while the panel runs. The backup needs the master key to be of use, so keep
`master.key` as well, in a different place. To restore, stop Wyvern and put both files back as
`wyvern.db` and `master.key`.

Before an update changes the database, Wyvern saves a copy in the same `backups` folder.

## Alerts

Rules and destinations are under **Alerts**. A new panel already watches for servers that are
offline for 2 minutes, disks at 90%, memory at 95% for 5 minutes, failed units, and watched
certificates with 14 days left.

| Destination | What to enter |
|---|---|
| Discord | the webhook URL from the channel's integration settings |
| ntfy | the topic URL, such as `https://ntfy.sh/a-long-secret-name` |
| Webhook | any URL. It receives a `POST` with JSON |

The webhook body:

```json
{
	"text": "db-2: disk / 91%",
	"resolved": false,
	"alerts": [{ "kind": "disk", "serverId": 7, "serverName": "db-2", "message": "disk / 91%", "severity": "warn", "since": 1798300000000 }]
}
```

Dismiss an alert under the bell to hide it and stop its messages. It comes back if the problem
returns after clearing, or gets worse. Dismissed alerts are listed under **Alerts**, where you can
restore them.

Alerts are only sent while Wyvern runs. It cannot tell you that its own machine went down.

## How long data is kept

| Data | Kept |
|---|---|
| Every sample, 5 s apart while you watch and 60 s otherwise | 1 hour, in memory |
| Averages per minute | 24 hours |
| Averages per 15 minutes | 30 days |
| Output of runs | until Wyvern restarts, 50 runs at most |
| Audit log | forever |

# Running the panel

Wyvern works without any configuration. This page is for when you want it to start by itself, open it from
another device, or keep a backup.

## Install it

`npx` is good for trying it out. To keep it, install it:

```sh
npm install -g @astrine-works/wyvern
```

From then on, `wyvern` starts the panel. Run the same command again to update it.

## Start it at boot

On a Linux machine with systemd, create the file `/etc/systemd/system/wyvern.service`:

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

`command -v wyvern` shows where Wyvern is. If that is not `/usr/bin/wyvern`, change the `ExecStart` line.
Then run:

```sh
sudo useradd --system --shell /usr/sbin/nologin wyvern
sudo systemctl enable --now wyvern
sudo journalctl -u wyvern
```

The last command shows the setup link. This is a new, empty panel, because its data is in
`/var/lib/wyvern`. If you already have servers in Wyvern, [move your data](#back-up-and-restore) there
first.

## Open it from elsewhere

Wyvern only answers on the machine it runs on. There are three ways to reach it from somewhere else. If you
are not sure, take the first.

### Through SSH: nothing to set up

Can you log in to the machine that runs Wyvern? Then run this on the computer in front of you:

```sh
ssh -L 7340:127.0.0.1:7340 you@panel-machine
```

As long as it runs, `http://wyvern.localhost:7340` opens the panel.

### With a domain name

This gives you an address such as `https://panel.example.com` that also works on your phone. You need a
domain and a web server like Caddy or nginx in front of Wyvern.

Anyone on the internet can then see the login page. Read [Security](security.md) first, and think about
allowing only your VPN or home address.

Start Wyvern with:

```sh
wyvern --trust-proxy --public-url https://panel.example.com
```

With **Caddy**, this is the whole configuration, and HTTPS works by itself:

```
panel.example.com {
	reverse_proxy 127.0.0.1:7340
}
```

With **nginx**, put this into the `server` block of a site that already has HTTPS:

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

Only use `--trust-proxy` if there really is a web server in front. Without one, others could pretend to come
from a different address.

### With your own certificate

If you have certificate files, Wyvern can do HTTPS itself:

```sh
wyvern --host 0.0.0.0 --public-url https://panel.example.com:7340 \
  --tls-cert fullchain.pem --tls-key privkey.pem
```

Restart Wyvern after the certificate is renewed.

## Back up and restore

Everything Wyvern knows is in two files:

| File | What it is |
|---|---|
| `wyvern.db` | your servers, settings and history |
| `master.key` | the key that unlocks the SSH keys in it |

They are in `~/.local/share/wyvern`, or where `--data-dir` points.

**To back up,** run this. Wyvern can keep running:

```sh
wyvern backup /mnt/usb/wyvern.db
```

Copy `master.key` as well. **Without it, the backup cannot be used.** Keep the two in different places,
because together they open all your servers.

**To restore, or to move to another machine,** stop Wyvern and put both files into the data folder, named
`wyvern.db` and `master.key`. If it runs as a service there, give them to its user with
`sudo chown wyvern: /var/lib/wyvern/*`.

Before an update changes the database, Wyvern saves a copy in the `backups` folder beside it.

## All options

You can pass an option when you start Wyvern, or set the variable, for example in the service file.

| Option | Variable | Normally | What it does |
|---|---|---|---|
| `--port` | `WYVERN_PORT` | `7340` | the port to answer on |
| `--host` | `WYVERN_HOST` | `127.0.0.1` | the address to answer on. Others need HTTPS |
| `--data-dir` | `WYVERN_DATA_DIR` | `~/.local/share/wyvern` | where the data is kept |
| `--public-url` | `WYVERN_PUBLIC_URL` | | the address you type into the browser |
| `--trust-proxy` | `WYVERN_TRUST_PROXY=1` | off | a web server in front handles HTTPS |
| `--tls-cert`, `--tls-key` | `WYVERN_TLS_CERT`, `WYVERN_TLS_KEY` | | certificate files for HTTPS |
| | `WYVERN_MASTER_KEY` | | the master key itself, instead of the file |
| `--insecure-skip-code` | none | off | no authenticator code, only for trying it out |

About the last one: it only works while nobody else can reach the panel. An account you make this way has
no authenticator, so run `wyvern reset-password` before you use Wyvern for real.

## How long things are kept

| What | How long |
|---|---|
| Detailed charts | 1 hour |
| Charts by the minute | 24 hours |
| Charts by the quarter hour | 30 days |
| Output of scripts you ran | until Wyvern restarts, the last 50 |
| The audit log | forever |

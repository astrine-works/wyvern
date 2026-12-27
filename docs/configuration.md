# Running the panel

Wyvern works without any configuration. This page is for when you want to put it on a server, open it from
another device, update it, or keep a backup.

## Install it

`npx` is good for trying it out. To keep it on your own computer, install it:

```sh
npm install -g @astrine-works/wyvern
```

From then on, `wyvern` starts the panel, and it runs until you close the terminal. If npm says `EACCES`, put `sudo`
in front. npm may also warn that it did not run an install script of `ssh2`. Wyvern does not need it.

## Put it on a server

On a machine that is always on, Wyvern can watch your servers and send alerts day and night. A small one is enough.
Pick one that you trust and that does little else, because it will hold the keys to all the others.

These steps are for Linux with systemd, which is almost every distribution except Alpine.

### 1. Install Node

You need Node 24 or newer, installed for the whole system. One from `nvm` does not work here, because it is in your
home folder, where the service cannot reach it. On Debian and Ubuntu:

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x -o nodesource.sh
sudo bash nodesource.sh
sudo apt install -y nodejs
```

For other systems, see [nodejs.org](https://nodejs.org/en/download). `node --version` tells you what you have.

### 2. Install Wyvern

```sh
sudo npm install -g @astrine-works/wyvern
```

### 3. Make it a service

Create the file `/etc/systemd/system/wyvern.service`:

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
StateDirectoryMode=0700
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

Wyvern now runs, and starts again after a reboot. The last command shows the setup link.

This is a new, empty panel, because its data is in `/var/lib/wyvern`. If you already have servers in Wyvern,
[move your data](#back-up-and-restore) there first.

### 4. Open it

The panel only answers on the server itself, so the link does not open on your computer yet. The next part shows how to
get there. You do not have to open port 7340 in the firewall for it.

## Change the options of the service

A service gets its [options](#all-options) as variables. Run `sudo systemctl edit wyvern` and add the ones you need
where the file tells you to, for example:

```ini
[Service]
Environment=WYVERN_TRUST_PROXY=1
Environment=WYVERN_PUBLIC_URL=https://panel.example.com
```

Then run `sudo systemctl restart wyvern`.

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

Start Wyvern like this, or set the same two [for the service](#change-the-options-of-the-service):

```sh
wyvern --trust-proxy --public-url https://panel.example.com
```

If you have not set it up yet, the setup link now starts with your address.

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

If nothing but Wyvern uses this name, let the web server also send the header
`Strict-Transport-Security: max-age=31536000`. Browsers then never open the panel without HTTPS.

### With your own certificate

If you have certificate files, Wyvern can do HTTPS itself:

```sh
wyvern --host 0.0.0.0 --public-url https://panel.example.com:7340 \
  --tls-cert fullchain.pem --tls-key privkey.pem
```

Restart Wyvern after the certificate is renewed. If it runs as a service, its user `wyvern` must be able to read both
files.

## Update it

Read the [changelog](https://github.com/astrine-works/wyvern/blob/master/CHANGELOG.md) first. While Wyvern is in beta,
an update may change how something works.

| You run it | To update |
|---|---|
| with `npx` | stop it, then run `npx @astrine-works/wyvern@latest` |
| installed on your computer | run `npm install -g @astrine-works/wyvern@latest`, then start it again |
| as a service | run the two commands below |

```sh
sudo npm install -g @astrine-works/wyvern@latest
sudo systemctl restart wyvern
```

You stay logged in, and your servers keep running. Open terminals and tunnels close. The version is at the bottom of
**Settings**.

### Go back to an older version

Install it by its number, such as `@astrine-works/wyvern@0.1.0`, and restart Wyvern.

If it then says that the database "was written by a newer Wyvern", the update had changed the database. Before it does
that, Wyvern saves a copy named `before-migration-` and a number in the `backups` folder. [Restore](#back-up-and-restore)
the one from the day of the update. What you did in Wyvern since then is lost.

## Back up and restore

Everything Wyvern knows is in two files:

| File | What it is |
|---|---|
| `wyvern.db` | your servers, settings and history |
| `master.key` | the key that unlocks the SSH keys in it |

They are in `~/.local/share/wyvern`, or where `--data-dir` points. For the service, that is `/var/lib/wyvern`.

### Back up

Wyvern can keep running. On your own computer:

```sh
wyvern backup /mnt/usb/wyvern.db
```

If it runs as a service:

```sh
sudo wyvern backup /mnt/usb/wyvern.db --data-dir /var/lib/wyvern
```

Use this command instead of copying `wyvern.db` yourself. While Wyvern runs, the newest changes are not in that file yet.

Copy `master.key` as well. It never changes, so once is enough. **Without it, the backup cannot be used.** Keep the two in
different places, because together they open all your servers.

### Restore, or move to another machine

1. Stop Wyvern. For the service, run `sudo systemctl stop wyvern`.
2. Put both files into the data folder, named `wyvern.db` and `master.key`. If there is a `wyvern.db-wal` or
   `wyvern.db-shm`, delete it: it belongs to the old database.
3. For the service, give the files to its user: `sudo chown -R wyvern: /var/lib/wyvern`.
4. Start Wyvern again. For the service, run `sudo systemctl start wyvern`.

If you moved, do not let the old panel run as well. Both would log in to your servers and send the same alerts.

## Remove it

```sh
sudo systemctl disable --now wyvern
sudo npm uninstall -g @astrine-works/wyvern
sudo rm -r /etc/systemd/system/wyvern.service /var/lib/wyvern
```

The last line deletes the keys to your servers, so make sure that you have another way in. The servers still accept those
keys until you [delete them there](adding-servers.md#removing-a-server).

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

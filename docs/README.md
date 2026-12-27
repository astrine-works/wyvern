# Wyvern

A self-hosted web panel for running your Linux servers: add them, see their health, and act on them
from one place. It works over SSH, so there is nothing to install on the servers.

```sh
npx @astrine-works/wyvern        # starts the panel, prints a one-time setup link
```

![The fleet page: one row per server, with what needs attention beside it](images/fleet.png)

| Read this | When you want to |
|---|---|
| [Getting started](getting-started.md) | install Wyvern and reach your first server |
| [Adding servers](adding-servers.md) | use your own keys, a jump host or `~/.ssh/config`, or see what each distribution supports |
| [Websites](sites.md) | manage sites in nginx, OpenResty, Caddy and Apache |
| [Repos](repos.md) | manage git repos on your servers, deploy them, and connect GitHub |
| [Configuration](configuration.md) | change the address, use HTTPS or a reverse proxy, back up, run it as a service |
| [Security](security.md) | know what Wyvern protects, what it does not, and how to run it safely |
| [Troubleshooting](troubleshooting.md) | find out why something does not work |

## What it does

| Area | Contents |
|---|---|
| Overview | CPU, memory, disk, network, load, failed units and pending updates, live and for the last 30 days |
| Terminal | tabs, splits and search, with optional `tmux` so a session survives a lost connection |
| Files | browse, upload, download, rename, change modes, and edit with a warning when the file changed meanwhile |
| Sites | websites in nginx, OpenResty, Caddy and Apache, with a tested config and automatic undo |
| Repos | pull, commit and deploy on your servers. Pull requests, issues and checks on GitHub |
| Services | start, stop, restart and enable systemd services, read their unit files and logs |
| Processes | sort, filter, send signals, change priority |
| Containers | Docker containers and Compose projects: start, stop, logs, a shell inside |
| Logs | follow the journal, a file or a container, filter and pause |
| System | reboot, package updates, users, timers, cron, `ufw` rules |
| Network | listening ports, SSH tunnels, certificate expiry |
| Run | one script on many servers by tag, with output and exit code for each |
| Alerts | offline, disk, memory, load, failed units and certificates, to Discord, ntfy or a webhook |

A server only shows what it supports. One person owns a panel; there are no teams yet.

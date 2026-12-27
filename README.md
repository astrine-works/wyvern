<h1 align=center>Wyvern</h1>

A self-hosted web panel for running your Linux servers: add them, see their health, and act on them
from one place.

```sh
npx @astrine-works/wyvern        # starts the panel, prints a one-time setup link
```

![The fleet page: one row per server, with what needs attention beside it](docs/images/fleet.png)

- **0** things to install on your servers: Wyvern works over SSH
- **5** distributions behind the parser tests: Debian, Ubuntu, Fedora, Arch and Alpine
- **4** direct runtime dependencies, and no compiler needed to install
- **1.7 MB** download, fonts included, with no requests to third parties

## What you can do

- Add many servers from one pasted list, then update, reboot or run commands on any selection of them
- Watch CPU, memory, disk, network and load, live and for the last 30 days
- Open terminals with tabs, splits and `tmux`
- Edit files, also as root, without losing their owner or mode
- Control systemd services, processes, Docker containers and Compose projects
- Install nginx, Caddy or Apache, and manage websites in them and in OpenResty, with a tested config and automatic undo
- Pull, commit and deploy git repos on your servers
- Merge pull requests, handle issues and rerun checks on GitHub
- Follow the journal, log files and container logs
- Install updates, edit `ufw` rules and cron, reboot
- Tunnel to private ports and watch certificates
- Run a script on many servers by tag, with output and exit code for each
- Get alerts through Discord, ntfy or a webhook

## Before you use it

Wyvern is effectively root on every server you add. It listens only on your own machine by default,
and needs a password and an authenticator code. Read [Security](docs/security.md) before you open it
to a network.

It is made for one owner. Teams, Windows and BSD servers are not supported.

## Documentation

[Getting started](docs/getting-started.md) ·
[Adding servers](docs/adding-servers.md) ·
[Websites](docs/sites.md) ·
[Repos](docs/repos.md) ·
[Configuration](docs/configuration.md) ·
[Security](docs/security.md) ·
[Troubleshooting](docs/troubleshooting.md)

The same pages are on [docs.astrine.works](https://docs.astrine.works/wyvern/).

## Development

Needs Node 24, [bun](https://bun.sh) and, for the integration tests, Docker.

```sh
bun install
bun run dev                 # the panel on :7340 and Vite on :5173. Open http://localhost:5173
bun run check               # types
bun run test                # unit tests
bun run test:integration    # against real sshd and systemd in containers
bun run test:ui             # in a real browser
```

The test containers run without `--privileged` on purpose:
[`test/targets/run-args.ts`](test/targets/run-args.ts) explains why. Please keep it that way.

## License

[MIT](LICENSE)

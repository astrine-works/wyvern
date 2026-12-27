<h1 align=center>Wyvern</h1>

Wyvern is a web panel for your Linux servers. It shows how they are doing, and lets you fix, update
and set things up from your browser instead of juggling SSH windows.

You run it on your own computer or server. It reaches your servers over SSH, so there is nothing to
install on them.

> **Wyvern is in beta.** It works and is tested, but it is new, and things may still change between versions.
> Keep [a backup](docs/configuration.md#back-up-and-restore) and another way to log in to your servers.

![The fleet page: every server with its load, memory and disk, and what needs attention beside it](docs/images/fleet.png)

## Try it

You need [Node 24](https://nodejs.org) or newer and an authenticator app on your phone.

```sh
npx @astrine-works/wyvern
```

It prints a link. Open it, choose a password, and add your first server. The
[getting started guide](docs/getting-started.md) goes through it step by step and takes about ten
minutes.

If you like it, [put it on a server](docs/configuration.md#put-it-on-a-server), so that it is always there.

## What you can do with it

**Keep an eye on things.** See CPU, memory, disk and network for all your servers at once, with 30 days
of history. Get a message on Discord or your phone when one goes down or a disk fills up.

**Do the everyday work.** Open a terminal, edit files, follow logs, restart services and containers,
install updates, and change firewall rules.

**Look after many servers.** Paste a list to add them all at once. Then update them, restart them or
run a command on as many as you like.

**Run websites.** Install nginx, Caddy or Apache and add sites with a few clicks. If a change breaks the
config, Wyvern puts the old one back.

**Ship your code.** Pull and deploy git repos on your servers, and merge pull requests and answer issues
on GitHub.

## Is it safe?

Wyvern can do anything on the servers you add, so treat it like the keys to all of them. That is why it
only answers on your own computer unless you change that, asks for a password and a code from your
phone, and keeps your SSH keys encrypted.

Please read [Security](docs/security.md) before you make it reachable from anywhere else.

## Good to know

- It is made for one person. There are no teams or separate accounts.
- It works with Debian, Ubuntu, Fedora, Arch, Alpine and distributions close to them. Windows and BSD
  servers are not supported.
- It sends no data to anyone. It only talks to your servers, and to GitHub and your alert channels if
  you connect them.

## Documentation

| Guide | What it is about |
|---|---|
| [Getting started](docs/getting-started.md) | install Wyvern and connect your first server |
| [Everyday use](docs/everyday-use.md) | terminals, files, logs, services, updates and the rest |
| [Adding servers](docs/adding-servers.md) | SSH keys, jump hosts and root access |
| [Many servers](docs/many-servers.md) | add and manage dozens at a time |
| [Websites](docs/sites.md) · [Repos and GitHub](docs/repos.md) · [Alerts](docs/alerts.md) | one page for each |
| [Running the panel](docs/configuration.md) | put it on a server, open it from elsewhere, update it, back it up |
| [Security](docs/security.md) · [Troubleshooting](docs/troubleshooting.md) | before and after something goes wrong |

You can also read them on [docs.astrine.works](https://docs.astrine.works/wyvern/).

Found a bug or missing something? [Open an issue](https://github.com/astrine-works/wyvern/issues). To
work on Wyvern itself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)

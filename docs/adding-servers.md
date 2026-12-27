# Adding servers

## Ways in

| You have | Do this |
|---|---|
| A shell on the server | run the command Wyvern shows |
| The user's password | choose **Use a password once** |
| A key that already works | choose **Use my own** and paste the private key |
| Entries in `~/.ssh/config` | choose **From ~/.ssh/config** |

The config import reads the file of the user who runs Wyvern, on the machine that runs it. A key
that an entry names is used if it has no passphrase. Otherwise the server gets a new key.

Each server you add still shows its host key once, for you to confirm.

## Servers behind a jump host

Add the jump host first. Then pick it under **Connect through** when you add the server behind it.
The address is looked up from the jump host, so private names work.

A server behind NAT that no jump host reaches needs a VPN, such as Tailscale or WireGuard. Use its
VPN address.

## Root access

Wyvern finds out how the account can become root:

| Account | What happens |
|---|---|
| root | everything works, and every mistake counts |
| `sudo` without a password | everything works |
| `sudo` with a password | you are asked, and the password is kept in memory for five minutes |
| no `sudo` | you can look, and change what the account owns |

An account in the `docker` group needs no password for containers. That group is equal to root:
anyone in it can take over the server.

## What works where

| | systemd distributions | Alpine and others |
|---|---|---|
| Metrics, terminal, files, processes, ports | yes | yes |
| Services, timers, journal | yes | no |
| Package updates | `apt`, `dnf`, `pacman`, `zypper` | `apk` |
| Containers | with Docker | with Docker |
| Firewall | with `ufw` | with `ufw` |

The parsers are tested against output recorded on Debian, Ubuntu, Fedora, Arch and Alpine. Windows
and BSD are not supported.

## Removing a server

Removing a server from Wyvern deletes its key here. The public key stays on the server, on the line
that ends in `wyvern` in `~/.ssh/authorized_keys`. Delete that line too.

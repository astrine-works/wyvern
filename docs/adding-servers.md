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

## Many at once

Choose **Many** and paste a list, one server per line. All of these work, also mixed:

```
203.0.113.7
root@203.0.113.8:2222
web-1 203.0.113.9 #web #eu
web-2,203.0.113.10,22,root
ssh root@203.0.113.11 -p 2222
```

An Ansible inventory in INI form works too, and its groups become tags.

Next you pick the SSH key:

| Key | When |
|---|---|
| A new key for each server | safest, and Wyvern installs them all if you type the password once |
| One new key for all of them | you want one command to put in cloud-init or your own scripts |
| My own key | it can already log in everywhere |

Then **Connect servers** lists every server with its host key. Check the fingerprints there, or at least
a few of them, and connect them all with one button. Keys marked **known** are in `~/.ssh/known_hosts`
on the machine that runs Wyvern, so you have confirmed them before. Servers with another password or
without an answer stay in the list, so you can try them again.

## Managing many

- **Servers** filters by name, address, tag and state. Tick some or all of them to run a command,
  install updates, change tags, reboot or remove.
- If root needs a password, you type it once for all of them. The ones it does not fit are asked for
  separately.
- After a run, the servers where it failed come first, and one button repeats it on just those.
- If many servers go away at the same moment, you get one message instead of one for each.

A test with 75 servers is part of Wyvern. Watching all of them live takes about 2% of one CPU core.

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

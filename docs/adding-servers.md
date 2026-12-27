# Adding servers

[Getting started](getting-started.md) shows the normal way to add a server. This page is for everything
that is a little different. To add a whole list, see [Many servers](many-servers.md).

## Which way in is right for me?

| You have | Do this |
|---|---|
| the user's password | choose **Use a password once** |
| another way to log in | run the command that Wyvern shows on the server |
| an SSH key that already works | choose **Use my own** and paste the private key |
| servers in `~/.ssh/config` | choose **From ~/.ssh/config** and tick them |

By default, each server gets a key of its own. If one is ever stolen, it opens only that server.

The `~/.ssh/config` it reads is the one on the machine that runs Wyvern. If an entry names a key without a
passphrase, Wyvern uses that key. Otherwise the server gets a new one.

## Which user should I take?

Wyvern can do what the user can do:

| The user | What it means for you |
|---|---|
| can use `sudo` with a password | **recommended.** Everything works, and you type the password when root is needed |
| can use `sudo` without a password | everything works, without questions |
| is `root` | everything works, but nothing stands between a mistake and your server |
| cannot use `sudo` | you can look at everything the user can see, and change its own files |

Being in the `docker` group is as good as being root, because containers can reach the whole system. Keep
that in mind if you think an account is limited.

## Servers you cannot reach directly

Some servers are only reachable through another one, often called a **jump host** or bastion.

1. Add the jump host to Wyvern.
2. Add the server behind it, and pick the jump host under **Connect through**.

Enter the address the way the jump host knows it. Private names and addresses such as `10.0.0.5` work.

Is the server at home behind a router, with no jump host? Put both machines into a VPN such as Tailscale
or WireGuard, and use the server's VPN address.

## What works on which system

Wyvern shows you only what a server supports.

| | Debian, Ubuntu, Fedora, Arch and similar | Alpine |
|---|---|---|
| Charts, terminal, files, processes, network | yes | yes |
| Websites | yes | yes |
| Package updates | yes | yes |
| Services and timers | yes | no |
| Containers | if Docker is installed | if Docker is installed |
| Firewall | if `ufw` is installed | if `ufw` is installed |

Windows and BSD servers do not work.

## Removing a server

**Remove** makes Wyvern forget the server and its key. Nothing changes on the server itself, so the public
key stays there. To clean up, delete the line that ends in `wyvern` from `~/.ssh/authorized_keys` on the
server.

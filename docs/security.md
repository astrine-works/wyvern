# Security

Whoever controls Wyvern controls every server in it. This page tells you how to run it safely, what it does to
protect you, and what it cannot do.

## The short version

1. **Run it on a machine you trust,** and keep that machine up to date.
2. **Do not put it on the public internet** if you can avoid it. Use
   [SSH or a VPN](configuration.md#open-it-from-elsewhere).
3. **Log in to your servers as a normal user** whose `sudo` asks for a password. A stolen key is then not enough
   to take a server over.
4. **Check fingerprints** when you add a server, and take it seriously if Wyvern says that one has changed.
5. **Keep your backup and `master.key` in different places.**
6. **Open it at `wyvern.localhost`,** not `localhost`. Otherwise other web apps on your computer could get hold
   of your login.

## What happens to your passwords and keys

| What | Where it goes |
|---|---|
| Your Wyvern password | stored in a form that cannot be turned back into the password |
| SSH keys of your servers | stored encrypted. You can export one, after typing your password again |
| A server password you use once | used for one login, then forgotten |
| Your `sudo` password | kept in memory for five minutes, or until a run on many servers is through. Never written down |
| Your GitHub login | stored encrypted. Servers never see it |
| Scripts you run or deploy | sent so that other users of the server cannot read them. The audit log keeps them, so put no passwords in them |

If you enter one `sudo` password for many servers, each of those servers gets to see it. Do not do that if you do
not trust one of them.

## How Wyvern protects you

| What could happen | What Wyvern does |
|---|---|
| Someone opens your new panel before you | setup needs a link that only the console shows, and it works once |
| Someone guesses or steals your password | they also need a code from your phone, and have few attempts |
| Someone copied your login from the browser | changing your password ends every session, also a copied one |
| Someone finds your browser open | adding servers, exporting keys and accepting a changed fingerprint need the password again |
| Another website tries to use your login | requests only count if they come from the panel's own page |
| Someone pretends to be your server | Wyvern compares the fingerprint each time, and stops if it is different |
| A server you added is hacked | what it sends is only ever shown as text, so it cannot take over your browser |
| Another user on a server sets a trap | as root, Wyvern refuses to follow links that could lead it to the wrong file |
| Someone copies the database | keys and logins in it are useless without the master key |
| You want to know what happened | everything is in the audit log |

Wyvern also never repeats a login that was refused, so tools such as fail2ban do not lock it out.

## What it cannot protect you from

- **A hacked panel machine.** Whoever is root there has everything. The master key normally lies beside the database.
  If you have a safe place for secrets, set it as `WYVERN_MASTER_KEY` from there instead.
- **Your own commands.** Terminals, scripts and file changes do what you tell them.
- **Everything on GitHub.** If you connect it, whoever controls the panel can change your repos.
- **A forged audit log.** Nobody can change it through Wyvern. Someone with access to the database file could.
- **Being kept out.** If someone keeps trying to log in from many addresses, you may have to wait 15 minutes
  yourself.
- **Tunnels on a shared machine.** Every program and user on the machine that runs Wyvern can use a tunnel while
  it is open.

## I lost my password or my phone

On the machine that runs Wyvern:

```sh
wyvern reset-password
```

It logs everyone out and prints a new setup link. Your servers stay. If Wyvern runs as a service, use the same user
and data folder:

```sh
sudo -u wyvern wyvern reset-password --data-dir /var/lib/wyvern
```

## Technical details

Passwords are hashed with scrypt. The authenticator uses standard TOTP, and each code works once. SSH keys, the
authenticator secret, the GitHub login and webhook URLs are encrypted with AES-256-GCM. The session cookie is
`HttpOnly` and `SameSite=Strict`, and `Host` and `Origin` are checked on every request. As root, files are changed
through open descriptors, so that a path cannot be swapped halfway.

## You found a security problem?

Please report it privately through
[a security advisory on GitHub](https://github.com/astrine-works/wyvern/security/advisories/new), not in a public
issue.

# Security

Wyvern is effectively root on every server you add. Whoever controls the panel controls them all, so
run it on a machine you trust, and keep it and Node up to date.

## How to run it

- **Keep it off the public internet.** The default address is only reachable from the same machine.
  Use an SSH tunnel or a VPN to reach it from elsewhere.
- **Connect as a normal user with `sudo`,** and let `sudo` ask for a password. Then a stolen key alone
  is not enough to become root.
- **Remember that the `docker` group is equal to root.**
- **Open the panel at `wyvern.localhost`,** not `localhost`. Browsers send cookies to every port of a
  host name, so on `localhost` any other web app you run there would receive Wyvern's session cookie.

## What Wyvern does

| Risk | Protection |
|---|---|
| Someone opens the panel first | setup needs a link that is printed in the console and works once |
| Guessed or stolen password | scrypt, a required authenticator code that works once, and limited attempts |
| An unlocked browser | adding servers, exporting keys and trusting a changed host key ask for the password again |
| A malicious website | requests must carry the panel's own `Host` and `Origin`, and the cookie is `SameSite=Strict` |
| Someone impersonates a server | you confirm the host key once. If it changes, Wyvern stops and does not retry |
| A hostile server | its names, logs and files are shown as text, never as HTML. Scripts from outside are blocked, and downloads are always attachments |
| A hostile user on a server | as root, files are changed through open descriptors, and links in the path are refused |
| A hostile git repo | git runs only in repos you added, and as their owner, never as root in someone else's |
| A hacked server reaching for GitHub | the GitHub login stays in the panel. A server gets a key for one repo |
| Stolen database | private keys, the authenticator secret, the GitHub login and webhook URLs are encrypted with AES-256-GCM |
| Lockouts | a refused login is not repeated, so tools like fail2ban do not block the panel |
| Questions afterwards | every action is recorded in a log that Wyvern cannot change |

Your sudo password is sent only when `sudo` asks for it. It is kept in memory for five minutes, or
until a run on many servers has reached the last one. It is never written to disk, to the log or to a
command line. If you enter one password for many servers, each of them gets to see it.

## What it does not do

- **A compromised panel machine.** The master key lies beside the database by default, so encryption
  only helps when the database alone leaks. Set `WYVERN_MASTER_KEY` from a secret store to separate
  them. Even then, whoever controls the running process has the keys.
- **Protection from yourself.** The files, run and terminal pages do what you tell them, and so do
  deploy scripts.
- **A small GitHub permission.** OAuth gives access to all of your repos or none. Whoever controls the
  panel while GitHub is connected can change them.
- **A tamper-proof audit log.** The log refuses changes through Wyvern. Someone with access to the
  database file can still replace it.
- **Login attempts from many addresses.** After 100 attempts in 15 minutes, everyone has to wait, you
  included.

## Locked out

On the machine that runs Wyvern:

```sh
wyvern reset-password
```

This logs everyone out and prints a new setup link. Servers and keys stay.

## Reporting a problem

Please report vulnerabilities privately, through
[a security advisory on GitHub](https://github.com/astrine-works/wyvern/security/advisories/new).

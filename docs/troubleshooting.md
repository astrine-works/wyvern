# Troubleshooting

## The panel

**"Wyvern does not answer to this address."** You opened it under a name it does not know. Use
`http://wyvern.localhost:7340`, or set [`--public-url`](configuration.md#open-it-from-other-machines)
to the address you use.

**`wyvern.localhost` does not open.** Chrome, Edge and Firefox resolve it themselves. In a browser
that does not, add `127.0.0.1 wyvern.localhost` to `/etc/hosts`.

**The setup link is not valid any more.** Each start prints a new link, and only the newest works.
Restart Wyvern.

**The authenticator code is refused.** Codes depend on the time. Check the clock on your phone and on
the panel's machine. A code also works only once, so wait for the next one.

**"The master key is missing" or "does not match this database".** The database was moved without its
`master.key`, or `WYVERN_MASTER_KEY` changed. Without the right key the stored SSH keys cannot be
read. Restore it from your backup.

## Connecting

**Login refused.** The key is not in `authorized_keys` of that user, or its permissions are too open:

```sh
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
```

The log of `sshd` names the reason: `journalctl -u ssh -u sshd`.

**Connections are closed before they start.** OpenSSH 9.8 and newer blocks an address for a while
after failed logins, and fail2ban does the same. Wait a few minutes, then choose **Reconnect**.

**The host key has changed.** Expected after a reinstall. Otherwise find out why before you trust it.

**A server is degraded.** SSH works, but metrics do not answer. The usual cause is a network mount
that hangs, which blocks `df`. Try `df` in a terminal.

**Too many open sessions.** Wyvern opens more connections when `MaxSessions` is reached, up to six.
Close some terminals or logs, or raise `MaxSessions` in `sshd_config`.

## Actions

**"This needs root", but the account can use sudo.** Sudo has to be installed, and the account has to
be in the `sudo` or `wheel` group. After changing that, choose **Reconnect** or restart the panel.

**A file "is a link or was moved".** As root, Wyvern does not write through links, because someone
could swap them. Open the real location.

**Updates look out of date.** Wyvern reads the package index as it was last refreshed. Installing
updates refreshes it first.

**An upload does not fit.** Uploads are written beside their target first, so the disk needs room for
the new file as well as the old one.

**A folder download ends with an error.** The account cannot read everything in it. Turn on
**As root**.

**The container tab is missing.** Docker was not found, or the account can reach it neither directly
nor with `sudo`. Reconnect after installing it.

Something else? [Open an issue](https://github.com/astrine-works/wyvern/issues) with the version from
`wyvern --version`.

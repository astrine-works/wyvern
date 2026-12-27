# Troubleshooting

Look for the message you see, or for what does not work.

## Opening Wyvern

### The page does not open at all

Is Wyvern still running? With `npx`, it stops when you close its terminal. If it is a service,
[see below](#the-service-does-not-start).

Does it run on another machine than the one you sit at? Then you need
[a way to get there](configuration.md#open-it-from-elsewhere).

If `http://wyvern.localhost:7340` does not work but Wyvern runs, your browser may not know names that end in
`.localhost`. Chrome, Edge and Firefox do. For others, add this line to `/etc/hosts`:

```
127.0.0.1 wyvern.localhost
```

### The service does not start

`sudo journalctl -u wyvern -n 30` shows why.

- `status=203/EXEC` or `status=127` means that systemd does not find Wyvern or Node. Both have to be installed
  [for the whole system](configuration.md#1-install-node), and `ExecStart` has to name what `command -v wyvern` shows.
- "was written by a newer Wyvern" means that you went back to an older version. See
  [how to do that](configuration.md#go-back-to-an-older-version).

### "Wyvern does not answer to this address"

You opened it under a name it does not know. Use `http://wyvern.localhost:7340`. If you want to use your own address,
[tell Wyvern about it](configuration.md#open-it-from-elsewhere).

### The setup link does not work any more

Every start prints a new link, and only the newest one works. Restart Wyvern and use the new one. For the service, run
`sudo systemctl restart wyvern` and then `sudo journalctl -u wyvern -n 10`.

### The code from my app is refused

- Each code works once. Wait for the next one.
- After 10 wrong codes, no code is accepted for up to 15 minutes. If those were not you, someone knows your password: change it.
- The codes depend on the time. Check that the clocks of your phone and of the machine that runs Wyvern are right.

### I lost my password or my phone

See [Security](security.md#i-lost-my-password-or-my-phone).

### "The master key is missing" or "does not match this database"

Wyvern found its database, but not the `master.key` that belongs to it. This happens when only one of the two files was
moved. Put the right `master.key` back beside `wyvern.db`. Without it, the saved SSH keys cannot be read, and you would
have to start over.

## Connecting to a server

### "did not accept the key"

The key is not on the server, or the server does not like the permissions of the file. Choose **Use a password once** or
run the shown command again to install it. If that does not help, run this on the server as the user Wyvern logs in with:

```sh
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
```

The server writes the exact reason to its own log. You find it there with `journalctl -u ssh -u sshd`.

### "did not answer" or "Connection refused"

Check the address and port, and whether a firewall lets you in. Does `ssh user@address` work from the machine that runs
Wyvern? If not, Wyvern cannot get through either.

### It worked before, and now the connection closes at once

After several failed logins, many servers block the address for some minutes. Wait a little, then choose **Reconnect**
at the top of the server's page.

### The fingerprint of a server has changed

Did you just reinstall the server? Then this is normal, and you can accept the new one. If not, do not continue. Find out
why first, because someone could be pretending to be your server.

### The server is "degraded"

Wyvern can log in, but gets no readings. Most of the time a network drive on the server hangs. Open a terminal and run
`df`. If it does not come back, that is the cause.

### "Too many open sessions"

You have many terminals or logs open on this server. Close some. If you need that many, raise `MaxSessions` in the server's
`/etc/ssh/sshd_config`.

## Doing things

### "This needs root", but my user can use sudo

Wyvern looked before you set it up. Choose **Reconnect** (the plug at the top of the server's page), and it
looks again. If it still says so, check on the server that
`sudo` is installed and that the user is in the `sudo` or `wheel` group.

### A tab is missing

Wyvern hides what a server does not have. **Containers** needs Docker, and **Services** needs systemd. If you just installed
Docker, choose **Reconnect**.

### The list of updates looks old

Wyvern shows what the server knew when it last looked for updates itself. **Install updates** looks again first and then
installs them.

### "is a link or was moved"

As root, Wyvern does not save through links that other users can change, because they could make them lead elsewhere.
Open the real file instead.

### An upload does not fit

While uploading, the old and the new file both need space. Free some first.

### Downloading a folder ends with an error

Your user cannot read everything in it. Turn on **As root** and try again.

### A website does not work

See the [questions about websites](sites.md#common-questions).

## Still stuck?

[Open an issue](https://github.com/astrine-works/wyvern/issues). Please say what you did, what you saw, and which version
`wyvern --version` shows.

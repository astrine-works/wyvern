# Getting started

## Requirements

- **Node 24 or newer** on the machine that runs Wyvern. No compiler is needed.
- **Linux servers you can reach over SSH.** Nothing is installed on them.
- An authenticator app, such as Aegis, 1Password or Google Authenticator.

## Start the panel

```sh
npx @astrine-works/wyvern
```

Or install it, which gives you the `wyvern` command:

```sh
npm install -g @astrine-works/wyvern
wyvern
```

Wyvern prints a link:

```
Open this link to finish the setup. It works once:

  http://wyvern.localhost:7340/setup#...
```

Open it on the same machine. Names that end in `.localhost` always mean your own computer. Choose a
name and a password, scan the code with your authenticator app, and enter the six digits it shows.

> The panel only listens on your own machine. To open it from elsewhere, read
> [Configuration](configuration.md#open-it-from-other-machines) first.

## Add a server

1. Choose **Add a server** and enter its address and user. A normal account that can use `sudo` is
   safer than root.
2. Wyvern creates a key for this server only and shows a command. Run it on the server as that user.
   It adds the public key and prints the server's fingerprints.
3. Compare the fingerprint on the page with the one the command printed. If they match, choose
   **It matches, connect**.

If the server accepts passwords, **Use a password once** installs the key for you instead. The
password is not stored.

## Find your way around

- **Ctrl K** opens the palette: type part of a server's name, or `web-1 logs`, or `reboot`.
- Actions that need root ask for your sudo password once and remember it for five minutes, in memory.
- **Fleet** is sorted by name. What needs you is listed on its right.
- Everything you do is recorded under **Audit**.

Next: [run Wyvern as a service](configuration.md#run-it-as-a-service), or
[set up alerts](configuration.md#alerts).

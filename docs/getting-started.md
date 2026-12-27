# Getting started

This guide takes you from nothing to a running panel with one server in it. It takes about ten minutes.

## What you need

- **A computer to run Wyvern on**, with [Node 24](https://nodejs.org) or newer. Your own computer is
  fine to begin with. `node --version` tells you what you have.
- **A Linux server** you can log in to over SSH.
- **An authenticator app** on your phone, such as Aegis, 1Password or Google Authenticator.

## 1. Start Wyvern

Run this in a terminal:

```sh
npx @astrine-works/wyvern
```

After a moment it prints a link:

```
Open this link to finish the setup. It works once:

  http://wyvern.localhost:7340/setup#...
```

Leave the terminal open. Wyvern runs as long as this command does.

## 2. Create your account

Open the link in a browser on the same computer. Then:

1. Choose a name and a password with at least 12 characters.
2. Scan the code on the page with your authenticator app.
3. Type the six digits the app shows.

You are in. Next time, open `http://wyvern.localhost:7340` and log in with the password and a new code
from the app.

> Is Wyvern running on another machine than the one you sit at? The link will not open from there.
> [Open it from elsewhere](configuration.md#open-it-from-elsewhere) shows what to do.

## 3. Add your server

Choose **Add a server** and enter its address and the user you log in as. A normal user that can use
`sudo` is safer than `root`.

Wyvern now needs a way to log in. There are two, and both end the same:

**With a password.** Choose **Use a password once** and type the user's password. Wyvern logs in, leaves
its own key there and forgets the password.

**With a command.** Log in to the server the way you always do, and run the command Wyvern shows you. Use
this if the server does not accept passwords.

## 4. Check the fingerprint

Before the first connection, Wyvern shows a **fingerprint**, something like `SHA256:v4n+RTDbFo...`.
Every server has its own. Checking it makes sure that you are talking to your server and not to someone
in between.

- If you ran the command, it printed the fingerprints. One of them should be the same.
- If you used a password, compare it with what your hosting provider shows, or run
  `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server.

If it matches, choose **It matches, connect**. You only do this once. Should the fingerprint ever change,
Wyvern stops and warns you.

A few seconds later the server is **online**, and its charts begin to fill.

## What now?

- Press **Ctrl K** and type `logs` or `terminal`. This is the fastest way to get anywhere.
- Look through [Everyday use](everyday-use.md) to see what each page can do.
- [Set up alerts](alerts.md), so you hear about problems before others do.
- Do you like it? [Put it on a server](configuration.md#put-it-on-a-server), so that it always runs and you can
  close that terminal. What you set up now can move there.

## Words you will come across

| Word | What it means |
|---|---|
| Panel | Wyvern itself, the program with the web page |
| SSH | the usual way to log in to a Linux server from afar |
| SSH key | a file that works like a very long password. Wyvern makes one for each server |
| Fingerprint, host key | how a server proves who it is |
| Root | the account that may do everything on a server |
| `sudo` | lets a normal user do one thing as root, usually after typing a password |
| Fleet | all your servers together |
| Tag | a word you give to servers, such as `web`, to find or pick them as a group |

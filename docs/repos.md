# Repos

**Repos** in the sidebar has two sides: git repos on your servers, and your GitHub account.

## On your servers

- **Find repos** lists what is in the home folders, `/srv`, `/opt`, `/var/www` and `/usr/local/src`. Pick
  the ones you want to manage, or enter a path.
- **Clone** puts a new one on a server. If only root can create the folder, Wyvern creates it and gives
  it to the account you connect with.

Only add repos you trust. Git runs programs that a repo's own settings name, even for `git status`, so
Wyvern does not run it in a repo before you add it.

For each repo you can fetch, pull, push, switch and create branches, look at changes, and commit all or
some of them. A pull only moves forward: if the branches have grown apart, merge them in the terminal.

Git always runs as the account that owns the repo. If that is not the account you connect with, Wyvern
needs your sudo password to switch to it.

### Deploy

A deploy pulls and then runs a script in the repo, such as:

```sh
npm ci && npm run build
systemctl restart app
```

The script does not run if the pull fails. It runs as the owner of the repo, or as root if you say so.

## GitHub

Choose **Connect GitHub**, enter the code on GitHub and approve the request. Then you can:

- see your repos and search them
- merge or close pull requests
- open, comment on and close issues
- rerun and cancel checks
- clone a repo to a server, private ones too

GitHub says that this gives full access to your repos. OAuth has no smaller choice that includes
private ones. To take it back, disconnect in Wyvern and remove Wyvern under **Applications** in your
GitHub settings.

### How servers get access

Your GitHub login never leaves the panel. When you clone from GitHub, the server creates a key of its
own, and Wyvern registers it on GitHub as a deploy key for that one repo. It can only read, unless you
tick **Let this server push**.

Only an admin of a repo can add deploy keys, and some organizations turn them off. Removing a repo from
Wyvern leaves its key on GitHub, under **Settings, Deploy keys** of the repo.

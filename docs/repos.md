# Repos and GitHub

**Repos** in the sidebar has two sides: the git repos on your servers, and your account on GitHub. You can
use either one without the other.

## Repos on your servers

### Add one

- **It is already on the server:** choose **Find repos**. Wyvern looks in the usual places, such as the home
  folders, `/srv`, `/opt` and `/var/www`. Tick the ones you want, or type a path.
- **It is not there yet:** choose **Clone** and enter its URL and the folder it should go to.

Only add repos you trust. A repo can contain settings that make git run programs, even if you only look at
it. That is why Wyvern leaves a repo alone until you add it.

### Work with it

Open a repo to see what changed. You can commit all of it or just some files, pull, push, and switch between
branches.

If a pull is refused because the two sides have grown apart, someone has to merge them. Wyvern leaves that to
you: open a terminal on the server and use `git merge` or `git rebase`.

### Deploy with one click

Many people update an app the same way each time: pull the new code, build it, restart it. Write the last two
steps down once in the **Deploy** tab of the repo, for example:

```sh
npm ci && npm run build
systemctl restart app
```

**Deploy now** then pulls and runs them. If the pull fails, the script does not run. Tick **Run the script as
root** if it restarts a service, as this one does.

## GitHub

### Connect your account

Choose **Connect GitHub**. Wyvern shows a short code. Enter it on GitHub and approve.

GitHub will say that Wyvern gets full access to your repos. There is no smaller choice that includes private
ones. The login is stored encrypted in your own panel and never leaves it.

You can then see your repos, merge pull requests, answer and close issues, and rerun checks that failed.

### Clone a private repo to a server

Open the repo on the GitHub side and choose **Clone to a server**. Wyvern takes care of the access. The server gets a key for this one repo.
It can only read, unless you tick **Let this server push**. If the server is ever broken into, your other repos
are safe.

This needs admin rights on the repo, because GitHub only lets admins add such keys. Some organizations do not
allow them at all.

### Disconnect

Disconnect in Wyvern, and remove Wyvern in your GitHub settings under **Applications**. If you gave servers
access to repos, delete their keys in each repo under **Settings** and **Deploy keys**.

## Good to know

Git always works as the user who owns the repo, so files do not suddenly belong to root. If that is a different
user than the one Wyvern logs in with, it asks for your `sudo` password.

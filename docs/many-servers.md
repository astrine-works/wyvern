# Many servers

Do you have a list of servers? You can add them all at once, and later pick any number of them to do the
same thing on each.

If you are new to Wyvern, try it with a few before you add them all.

## Add a whole list

### 1. Paste the list

Go to **Servers**, choose **Add servers**, then **Many**. Paste one server per line. Use whatever you
already have, all of these work:

```
203.0.113.7
root@203.0.113.8:2222
web-1 203.0.113.9 #web #eu
web-2,203.0.113.10,22,root
ssh root@203.0.113.11 -p 2222
```

Words with a `#` become [tags](#use-tags). An Ansible inventory (the kind with `[groups]`) works too, and
its groups become tags.

Wyvern tells you how many servers it found and which lines it did not understand. If some lines do not name
a user, you type it once for all of them.

### 2. Choose the key

| Choose | If |
|---|---|
| **A new key for each server** | you know the password of the servers. This is the safest |
| **One new key for all of them** | you would rather run one command everywhere, for example from a setup script |
| **My own key** | you have a key that already works on all of them |

### 3. Connect

You now see every server with its fingerprint. Compare them with what your provider shows. For a long list,
check at least a few. Servers marked **known** are ones you have connected to with `ssh` before from the
machine that runs Wyvern.

Type the password if you need one, and choose **Trust and connect**. All of them connect at once.

Did some not work? They stay in the list with the reason beside them. If they have a different password,
just type that one and try again.

You can leave this page and come back. As long as some are left, the Servers page has a **Connect** button that
leads here.

## Do something on many servers

On the **Servers** page, tick the ones you want. The box at the top of the list ticks all of them.

![Three servers ticked, with the actions for them above the list](images/servers.png)

To find the right ones, type into the filter first. It looks at names, addresses, tags, systems and
states, so `web ubuntu` or `offline` work.

| Button | What it does |
|---|---|
| **Run a command** | opens **Run** with these servers picked |
| **Update packages** | installs all updates that are waiting |
| **Tags** | adds and removes tags |
| **Reboot** | restarts them. You have to type how many, so it does not happen by accident |
| **Remove** | makes Wyvern forget them, with the same question |

If root needs a password, you type it once for all of them. If it does not fit a few, Wyvern asks again for
just those, or you go on without them.

## Run a command or script

**Run** sends the same script to every server you pick, and shows the output of each.

- Pick servers one by one, or click a tag to pick its whole group.
- Tick **As root** if the script needs it.
- **Save as snippet** keeps the script for next time. You also find it with **Ctrl K**.

When it is done, the servers where it failed are at the top. **Run again** repeats it on just those.

Try a new script on one server before you run it on all of them.

## Use tags

A tag is a word such as `web`, `production` or `berlin`. A server can have several. They let you:

- show one group on the Fleet page
- pick a group to run something on
- make [alert rules](alerts.md) for some servers only

## How many can it handle?

Wyvern is tested with 75 servers at once. Watching all of them live took about 2% of one CPU core and
200 MB of memory. More should work, but has not been tried.

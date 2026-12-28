# Everyday use

This page is sorted by what you want to do. Skip to the part you need.

## Get around quickly

Press **Ctrl K** anywhere and type a few letters. It finds servers, pages, saved scripts and actions:

| Type | To |
|---|---|
| `web-1` | open that server |
| `web-1 logs` | go straight to its logs |
| `web-1 reboot` | restart it, after a question |

## See how your servers are doing

**Fleet** lists every server with its CPU, memory, disk and load. Click a column title to sort by it, for
example to find the fullest disk. Click **offline** at the top to see only those.

On the right is **Needs attention**: servers that are down, full disks, failed services. If it says
"Nothing", you can close the tab.

Click a server for its charts over the last hour, day or month.

![One server, with its charts and details](images/server.png)

## When Wyvern asks for a password

Many actions need root. If your account needs a password for `sudo`, Wyvern asks for it when it is
needed. It remembers it for five minutes and never saves it. To make it forget sooner, choose
**Lock sudo** at the top of the server's page.

A few actions ask for your *Wyvern* password instead, such as adding a server. That is in case someone
finds your browser open.

## Use a terminal

Open the **Terminal** tab. The buttons on the right split it, so that you can see two at once.

| Keys | |
|---|---|
| Ctrl Shift C, Ctrl Shift V | copy and paste |
| Ctrl Shift F | search |

A terminal ends when the connection does. For something that takes long, use the **tmux** button. What
you start there keeps running, and you can come back to it later. The button shows up if `tmux` is
installed on the server.

## Edit, upload and download files

The **Files** tab works like any file manager.

- **Upload** by dropping files on the page.
- **Download** a folder and you get a `.tar.gz` of it.
- **Edit** a text file by clicking it. Ctrl S saves.

If someone else changed the file while you had it open, Wyvern tells you before it overwrites anything.

A folder with more than 300 entries shows more of them as you scroll, so your browser's search only finds those that
are already shown.

For files that belong to root, such as those in `/etc`, turn on **As root** first. The file keeps its
owner and permissions.

## Restart a service

Go to **Services** and click one, for example `nginx.service`. You see its state and last messages, and
can start, stop or restart it. **Enable at boot** decides whether it starts with the server.

The **Failed** filter shows what is broken.

## Find out what went wrong

**Logs** follows what a server writes as it happens. Pick one service, or a file such as
`/var/log/nginx/access.log`. Type into **Filter lines** to see only the lines with that word.

From a service or a container, **Follow logs** and **Logs** take you to the right place.

## Look after containers

**Containers** shows up if the server has Docker. Containers of one Compose project are listed together,
and you can start, stop or restart them as a group. You can also read a container's logs and open a shell
inside it.

Removing a container deletes everything in it that is not in a volume. Wyvern asks first.

## Find what uses all the CPU

**Processes** is sorted by CPU use. Click a process to end it. Try **TERM** first: it asks the program to
stop. **KILL** is for when that does not help.

## Install updates

The **System** tab lists the package updates that are waiting. **Install updates** installs all of
them and shows you what happens. If you lose the connection halfway, the server finishes on its own.

Wyvern tells you when a server has to restart to finish an update.

To update many servers at once, see [Many servers](many-servers.md#do-something-on-many-servers).

## Change the firewall

If the server has `ufw`, its rules are in the **System** tab. When you turn the firewall on, Wyvern first
allows the port it comes in through, so you cannot lock yourself out that way. You still can by deleting
that rule.

## Reach something that is not public

Say a database listens only on the server itself, on port 5432. In the **Network** tab, find port 5432 and
choose **Tunnel**. Wyvern then opens a port on the machine it runs on that leads there. It cannot be reached
from other machines, and it closes when Wyvern stops.

The same tab can watch HTTPS certificates and [alert you](alerts.md) before they run out.

## See what was done

**Audit** lists every action: what, when, on which server, and whether it worked. That includes files that
were opened as root. A script shows up when it has finished, so one that was cut off because Wyvern stopped is missing.
Wyvern does not let anyone change or delete these entries.

Under **Settings** you can change your password and log out other browsers. A new password also closes your
open terminals.

# Websites

**Sites** in the sidebar shows the websites of all your servers, in nginx, OpenResty, Caddy and Apache.
The **Sites** tab of a server shows only its own. Web servers inside containers are not looked at.

You can turn a site on or off, edit its config, remove it, and add a new one that passes requests to an
app or serves a folder. All of this needs root.

## Installing a web server

**Install a web server** adds nginx, Caddy or Apache from the packages of your system, starts it, and
makes it start at every boot. Not sure which one? Caddy gets HTTPS certificates by itself.

- Two web servers cannot use the same port. If something already uses port 80 or 443, Wyvern says so first.
- If the server has a firewall (`ufw` or `firewalld`), you can have ports 80 and 443 opened too.
- OpenResty has [packages of its own](https://openresty.org/en/linux-packages.html). Wyvern finds it once
  it is installed.

## What happens when you change something

1. Wyvern sets the old files aside and makes the change.
2. The web server tests its config.
3. It loads the config, and Wyvern checks that it really did.

If any step fails, the old files are put back and you see what the web server said. A mistake in a
config does not take your sites down. If the connection breaks halfway, the server finishes or undoes
the change on its own.

## Where site files are

| Web server | Folder | How a site is turned off |
|---|---|---|
| nginx, Apache on Debian and Ubuntu | `sites-available` | its link in `sites-enabled` is removed |
| nginx, Apache elsewhere | `conf.d` | `.disabled` is added to its name |
| Caddy, OpenResty | the folder that the main config includes | `.disabled` is added to its name |

Caddy and OpenResty start with everything in one file. The first time you add a site, Wyvern offers to
add one line to that file, so that each new site has a file of its own.

## HTTPS

Caddy gets certificates by itself. For the others, install Certbot and its plugin for your web server,
such as `python3-certbot-nginx`. Then **Get HTTPS** appears beside each site without a certificate. The
name must already lead to the server, and port 80 must be open.

The shield beside a site with HTTPS watches its certificate, so you are
[alerted](configuration.md#alerts) before it runs out.

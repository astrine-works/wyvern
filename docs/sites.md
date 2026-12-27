# Websites

**Sites** in the sidebar shows the websites of all your servers. You can add new ones, change or turn off
existing ones, and install a web server if there is none yet.

It works with nginx, Caddy, Apache and OpenResty. Web servers that run in containers do not show up. You
need an account that can use `sudo`.

## Put your first site online

1. **Install a web server,** if you have none. The button is at the top of **Sites**. If you do not know
   which one to take, take Caddy: it is the easiest, and handles HTTPS by itself. If the server has a
   firewall, tick the box that opens ports 80 and 443.
2. **Point your domain to the server.** At the company where you bought the domain, add an `A` record with
   the server's IP address. It can take a while until everyone sees it.
3. Choose **New site** and enter the domain. Then pick what it should show:
   - **a folder** with files, such as `/srv/my-site`. Upload them with the [Files](everyday-use.md#edit-upload-and-download-files) tab
   - **an app** that already runs on the server. Enter the port it listens on, such as `3000`
4. Click the arrow beside the site to open it.

### Try it without a domain

Enter a name that ends in `.localhost`, such as `cafe.localhost`. These names only work on your own computer.
When you click the arrow, Wyvern opens a private tunnel to the server and shows you the site. This works if
Wyvern runs on the computer you are sitting at.

With Caddy, your browser warns about the certificate of such a site. That is expected, because nobody can
prove who owns a `.localhost` name.

## Turn on HTTPS

**Caddy** does it by itself, as soon as the domain leads to the server.

**nginx, Apache and OpenResty** need [Certbot](https://certbot.eff.org), a free tool. Install it with the add-on
for your web server, for example `python3-certbot-nginx` on Debian and Ubuntu. Then **Get HTTPS** appears
beside each site that has no certificate.

The shield beside a site makes Wyvern watch its certificate and [alert you](alerts.md) before it runs out.

## Change a site

- **The tick box** turns a site off without deleting it.
- **Click the name** to edit its config.
- **The bin** deletes its config. The files of the site stay.

You cannot easily break anything here. Before a change counts, the web server checks it. If it does not like
it, Wyvern puts the old config back and shows you what was wrong. Your other sites keep running.

## Common questions

**The new web server does not start.** Two of them cannot use the same port. If nginx already runs, Caddy
cannot use port 80 as well. Wyvern warns you about this before it installs one.

**Where are the config files?**

| Web server | Folder |
|---|---|
| nginx and Apache on Debian and Ubuntu | `sites-available`, with a link in `sites-enabled` for sites that are on |
| nginx and Apache elsewhere | `conf.d` |
| Caddy and OpenResty | the folder that the main config includes |

A site that is off has `.disabled` at the end of its file name, or no link in `sites-enabled`.

**Why does it want to add a line to my config?** Some web servers start with everything in one file. Wyvern
adds one line, once, so that each new site can have a file of its own. Your existing sites stay as they are.

**Can I use OpenResty?** Yes, but you have to [install it yourself](https://openresty.org/en/linux-packages.html).
Wyvern finds it once it is there.

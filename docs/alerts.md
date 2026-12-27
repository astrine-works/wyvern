# Alerts

Wyvern can send you a message when something needs you. It already watches for the most common problems. You
only have to tell it where to send the messages.

## Get messages

Open **Alerts** and fill in one or more under **Where alerts go**. **Test** sends you a message right away.

**Discord.** In your server, open the settings of a channel, then **Integrations** and **Webhooks**. Create
one, copy its URL and paste it into Wyvern.

**Your phone, with ntfy.** Install the [ntfy](https://ntfy.sh) app and subscribe to a topic with a name that
nobody can guess, such as `my-servers-k3v9x2`. In Wyvern, enter `https://ntfy.sh/my-servers-k3v9x2`. Anyone
who knows the name can read the messages, so keep it secret.

**Something else.** Under **Webhook** you can enter any URL. See [below](#for-your-own-tools) for what it
receives.

## What it watches for

A new panel alerts you when:

- a server is offline for 2 minutes
- a disk is at 90% or more
- memory is at 95% or more for 5 minutes
- a service has failed
- a certificate you watch has 14 days or fewer left

It always tells you when a server refuses the login or its fingerprint changes, because then Wyvern cannot
watch it any more.

Click a rule's pencil to change it, or **Add** to make your own. With **Only servers with this tag**, a rule
applies to one group. You could allow backup servers fuller disks than the others, for example.

## Too many messages?

- **Dismiss** an alert under the bell at the top. It stays quiet until the problem is gone. If the problem
  comes back or gets worse, you hear about it again.
- Give the rule more minutes, so that short peaks do not count.
- Untick the rule to turn it off.

You also get a message when a problem is solved. If many servers go down at the same moment, you get one
message for all of them.

## What it cannot tell you

Alerts are only sent while Wyvern runs. If the machine it runs on goes down, nobody tells you. For important
servers, run Wyvern on a machine that is always on, and let another service watch that one.

## For your own tools

A webhook gets a `POST` request with JSON like this:

```json
{
	"text": "db-2: disk / 91%",
	"resolved": false,
	"alerts": [{ "kind": "disk", "serverId": 7, "serverName": "db-2", "message": "disk / 91%", "severity": "warn", "since": 1798300000000 }]
}
```

`resolved` is `true` when the problem is over. `severity` is `warn` or `crit`. `since` is the time it
started, in milliseconds.

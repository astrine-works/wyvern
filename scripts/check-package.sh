#!/bin/sh
# Installs the packed tarball in a clean container without a compiler and opens the UI.
set -e
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --silent --pack-destination "$tmp" >/dev/null
chmod 755 "$tmp"
docker run --rm --memory=1g --memory-swap=1g --pids-limit=512 -v "$tmp:/pack:ro" node:24-slim sh -ec '
	! command -v cc && ! command -v python3
	npm install -g --no-fund --no-audit /pack/*.tgz 2>&1 | tail -3
	su node -c "wyvern --version"
	su node -c "wyvern" > /tmp/log 2>&1 &
	for i in $(seq 50); do grep -q setup# /tmp/log && break; sleep 0.2; done
	cat /tmp/log
	node -e "
		const get = async (path) => { const r = await fetch(\"http://localhost:7340\" + path); if (!r.ok) throw new Error(path + \" \" + r.status); return r.text(); };
		(async () => {
			const page = await get(\"/\");
			const files = [...page.matchAll(/(?:src|href)=\"([^\"]+)\"/g)].map((m) => m[1]);
			if (files.length < 3) throw new Error(\"the page names no assets\");
			for (const f of files) await get(f);
			if (JSON.parse(await get(\"/api/status\")).status !== \"setup\") throw new Error(\"not ready for setup\");
			console.log(\"serves the UI:\", files.join(\" \"));
		})().catch((e) => { console.error(e); process.exit(1); });
	"
	stat -c "%a %n" /home/node/.local/share/wyvern /home/node/.local/share/wyvern/master.key
	su node -c "wyvern backup" | head -1
'

#!/bin/sh
# Starts the installed Wyvern with a new, empty panel and opens the UI. On Windows, run it in Git Bash.
set -e
log=$(mktemp)
wyvern --version
wyvern > "$log" 2>&1 &
trap 'kill $! 2>/dev/null || true' EXIT
for i in $(seq 100); do grep -q setup# "$log" && break; sleep 0.2; done
cat "$log"
node -e '
	const get = async (path) => { const r = await fetch("http://localhost:7340" + path); if (!r.ok) throw new Error(path + " " + r.status); return r.text(); };
	(async () => {
		const page = await get("/");
		const files = [...page.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
		if (files.length < 3) throw new Error("the page names no assets");
		for (const f of files) await get(f);
		if (JSON.parse(await get("/api/status")).status !== "setup") throw new Error("not ready for setup");
		console.log("serves the UI:", files.join(" "));
	})().catch((e) => { console.error(e); process.exit(1); });
'
wyvern backup

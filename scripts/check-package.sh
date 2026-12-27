#!/bin/sh
# Installs the packed tarball in a clean container without a compiler and opens the UI.
# The tarball stays in the folder given as $1, if any.
set -e
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm pack --silent --pack-destination "$tmp" >/dev/null
[ -z "$1" ] || { mkdir -p "$1" && cp "$tmp"/*.tgz "$1"; }
cp scripts/smoke.sh "$tmp"
chmod 755 "$tmp"
docker run --rm --memory=1g --memory-swap=1g --pids-limit=512 -v "$tmp:/pack:ro" node:24-slim sh -ec '
	! command -v cc && ! command -v python3
	npm install -g --no-fund --no-audit /pack/*.tgz 2>&1 | tail -3
	su node -c "sh /pack/smoke.sh"
	stat -c "%a %n" /home/node/.local/share/wyvern /home/node/.local/share/wyvern/master.key
'

#!/bin/sh
# Packs the module, adds it to a copy of the CWA template's app as `cwa add` would, then builds and serves that copy and opens its collaboration socket.
set -eu

[ $# -eq 1 ] && [ -f "$1/package.json" ] || { echo "Usage: $0 <a copy of the template's app folder>" >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
template="$(cd "$1" && pwd)"
work="$(mktemp -d)"
port="${PORT:-3411}"
api="${API_PORT:-3412}"
servers=""
trap '[ -z "$servers" ] || kill $servers 2>/dev/null || true; rm -rf "$work"' EXIT

fail() {
  echo "$1" >&2
  exit 1
}

(cd "$root" && pnpm pack --pack-destination "$work/pack")
mkdir "$work/app"
(cd "$template" && tar -c --exclude node_modules --exclude .nuxt --exclude .output .) | tar -x -C "$work/app"
cd "$work/app"
pnpm remove @cwa/nuxt-tiptap 2>/dev/null || true
pnpm add "$work"/pack/*.tgz
node -e "
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const modules = existsSync('extensions.json') ? JSON.parse(readFileSync('extensions.json', 'utf8')) : []
writeFileSync('extensions.json', JSON.stringify([...new Set([...modules, '@cwa/nuxt-tiptap'])]))
"

for package in yjs @tiptap+core prosemirror-model; do
  copies="$(find node_modules/.pnpm -maxdepth 1 -name "$package@*" | sed 's/_.*//' | sort -u | wc -l | tr -d ' ')"
  echo "$package: $copies version installed"
  [ "$copies" = "1" ] || fail "Expected one version of $package."
done

pnpm exec nuxt prepare
if node -e "process.exit(require('./package.json').scripts?.typecheck ? 0 : 1)"; then
  pnpm exec nuxt typecheck
fi
pnpm exec nuxt build

node -e "require('node:http').createServer((req, res) => req.url.includes('/site_config_parameters') ? res.writeHead(200, { 'content-type': 'application/ld+json' }).end('{\"member\":[]}') : res.writeHead(404, { 'content-type': 'application/ld+json' }).end('{}')).listen($api, '127.0.0.1')" &
servers="$!"
NUXT_CWA_COLLABORATION_SECRET="the secret of the template app's one server" NUXT_CWA_API_URL="http://127.0.0.1:$api/_api" NUXT_PUBLIC_CWA_API_URL_BROWSER="http://127.0.0.1:$api/_api" PORT="$port" node .output/server/index.mjs > "$work/server.log" 2>&1 &
servers="$servers $!"
tries=0
until status="$(curl -s -H 'accept: text/html' -o "$work/page.html" -w '%{http_code}' "http://127.0.0.1:$port/")" && [ "$status" != "000" ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || { cat "$work/server.log" >&2; fail "The built server did not answer."; }
  sleep 1
done

[ "$status" = "200" ] || [ "$status" = "404" ] || { cat "$work/server.log" >&2; fail "The built server answered / with $status."; }
grep -q '<html' "$work/page.html" || { cat "$work/server.log" >&2; fail "The built server did not send a page for /, but $status: $(head -c 400 "$work/page.html")"; }
node "$root/scripts/check-collaboration-socket.mjs" "$port" || { cat "$work/server.log" >&2; fail "The built server's collaboration socket did not answer as ours."; }
mentions="$(grep -Eo '.{0,120}(CwaTipTapEditor|ProseMirror).{0,60}' "$work/page.html" || true)"
[ -z "$mentions" ] || fail "A visitor's page mentions the editor: $mentions"
echo "The packed module works in the template's app."

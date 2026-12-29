#!/bin/sh
# Packs the module, installs it in a new app with pnpm's default settings (on NUXT_VERSION when set), then type-checks, builds and serves that app, and opens its collaboration socket.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
port="${PORT:-3311}"
servers=""
trap '[ -z "$servers" ] || kill $servers 2>/dev/null || true; rm -rf "$work"' EXIT

fail() {
  echo "$1" >&2
  exit 1
}

(cd "$root" && pnpm pack --pack-destination "$work/pack")
cp -R "$root/test/fresh-app" "$work/app"
cd "$work/app"
core="$(node -p "require('$root/package.json').dependencies['@tiptap/core']")"
pnpm add "$work"/pack/*.tgz "@tiptap/core@$core" ${NUXT_VERSION:+"nuxt@$NUXT_VERSION"}
[ -z "${NUXT_VERSION:-}" ] || [ "$(node -p "require('nuxt/package.json').version")" = "$NUXT_VERSION" ] || fail "Expected Nuxt $NUXT_VERSION."

for package in yjs @tiptap+core prosemirror-model; do
  copies="$(find node_modules/.pnpm -maxdepth 1 -name "$package@*" | sed 's/_.*//' | sort -u | wc -l | tr -d ' ')"
  echo "$package: $copies version installed"
  [ "$copies" = "1" ] || fail "Expected one version of $package."
done

pnpm exec nuxt prepare
pnpm exec nuxt typecheck
STRICT=false pnpm exec nuxt typecheck
pnpm exec nuxt build

editors="$(grep -lr 'ProseMirror-separator' .output/public/_nuxt)"
[ "$(echo "$editors" | wc -l | tr -d ' ')" = "1" ] || fail "Expected ProseMirror in one chunk, not: $editors"
editor="$(basename "$editors")"
providers="$(grep -lr HocuspocusProvider .output/public/_nuxt | xargs -n1 basename)"
[ "$(grep -lr cwa-tiptap-panel .output/public/_nuxt)" = "$editors" ] || fail "Expected the touch panel in the editor's chunk alone."
[ "$(grep -lr freshAppExtension .output/public/_nuxt)" = "$editors" ] || fail "Expected the app's tiptap.config.ts in the editor's chunk alone."

node -e "require('node:http').createServer((_, res) => res.setHeader('content-type', 'application/ld+json').end('{\"member\":[]}')).listen(3312, '127.0.0.1')" &
servers="$!"
NUXT_CWA_COLLABORATION_SECRET="the secret of the fresh app's one server" PORT="$port" node .output/server/index.mjs > "$work/server.log" 2>&1 &
servers="$servers $!"
tries=0
until curl -sf "http://127.0.0.1:$port/field" > "$work/page.html"; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || { cat "$work/server.log" >&2; fail "The built server did not answer."; }
  sleep 1
done

grep -q '<p>Sent by the server</p>' "$work/page.html" || fail "The server did not send the field's HTML."
node "$root/scripts/check-collaboration-socket.mjs" "$port" || { cat "$work/server.log" >&2; fail "The built server's collaboration socket did not answer as ours."; }
mentions="$(grep -Eo ".{0,120}($editor|CwaTipTapEditor).{0,60}" "$work/page.html" || true)"
[ -z "$mentions" ] || fail "A visitor's page mentions the editor: $mentions"
for provider in $providers; do
  ! grep -q "$provider" "$work/page.html" || fail "A visitor's page loads the co-editing connection: $provider"
done
echo "The packed module works in a new app."

// Turns package.json into the edge package's: named @cwa/nuxt-tiptap-edge, versioned by the minute and the commit it was built from.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function edgeOf(pkg, commit, minute) {
  if (!/^[0-9a-f]{7,}$/.test(commit)) {
    throw new Error(`Expected a short commit hash, got "${commit}".`)
  }
  return { ...pkg, name: `${pkg.name}-edge`, version: `0.0.0-${minute}.${commit}` }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = new URL('../package.json', import.meta.url)
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD']).toString().trim()
  const minute = Math.round(Date.now() / 60_000)
  const edge = edgeOf(pkg, commit, minute)
  writeFileSync(path, `${JSON.stringify(edge, null, 2)}\n`)
  console.log(`${edge.name}@${edge.version}`)
}

// Says whether the installed @cwa/nuxt is at least a given 2.0.0 alpha, counting any other version, such as an edge release's 0.0.0-, as newer.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const installed = JSON.parse(readFileSync(join(process.cwd(), 'node_modules/@cwa/nuxt/package.json'), 'utf8')) as { version: string }

export function moduleIsAtLeastAlpha(alpha: number, { version } = installed) {
  const prerelease = /^2\.0\.0-alpha\.(\d+)$/.exec(version)
  return !prerelease || Number(prerelease[1]) >= alpha
}

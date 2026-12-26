import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

export function distTagFor(version, publishedVersions, peer) {
  if (peer && !peer.released.some(release => semver.satisfies(release, peer.range, { includePrerelease: true }))) {
    return 'next'
  }
  const preRelease = version.split('-')[1]
  if (!preRelease) {
    return 'latest'
  }
  const hasStable = publishedVersions.some(published => !published.includes('-'))
  return hasStable ? preRelease.split('.')[0] : 'latest'
}

export function publishedVersions(view) {
  try {
    return [JSON.parse(view())].flat()
  }
  catch (error) {
    if (error.stdout && JSON.parse(error.stdout).error?.code === 'E404') {
      return []
    }
    throw error
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [name, version] = process.argv.slice(2)
  const versionsOf = name => publishedVersions(() => execFileSync('npm', ['view', name, 'versions', '--json'], { encoding: 'utf8' }))
  const range = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).peerDependencies['@cwa/nuxt']
  process.stdout.write(`${distTagFor(version, versionsOf(name), { range, released: versionsOf('@cwa/nuxt') })}\n`)
}

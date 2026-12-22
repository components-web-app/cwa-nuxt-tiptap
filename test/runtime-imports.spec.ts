// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
const ours = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.peerDependencies)])

function packageOf(specifier: string) {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
}

function importsOf(source: string) {
  const found = [...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+'([^']+)'|^\s*import\s+'([^']+)'|\bimport\('([^']+)'\)/gms)]
  return found.map(match => match[1] ?? match[2] ?? match[3]!)
}

test('the published code imports only what the package depends on, Node and the #-aliases of Nuxt and Nitro', () => {
  const files = readdirSync(`${root}src`, { recursive: true, encoding: 'utf8' }).filter(file => /\.(?:ts|vue)$/.test(file) && !/\.(?:spec|d)\.ts$/.test(file))
  const strangers = files.flatMap(file => importsOf(readFileSync(`${root}src/${file}`, 'utf8'))
    .filter(specifier => !specifier.startsWith('.') && !specifier.startsWith('#') && !specifier.startsWith('node:') && !ours.has(packageOf(specifier)))
    .map(specifier => `${file}: ${specifier}`))

  expect(strangers).toEqual([])
})

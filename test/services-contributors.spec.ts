import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { importsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
const importing = (name: string) => sources.filter(file => importsOf(join(src, file)).some(imported => imported.name === name))

test('only the relay writes sign whom a save names, where the bytes, the path and the user are known', () => {
  expect(importing('signContributors')).toEqual(['runtime/server/linking/relay-write.ts'])
})

test('only the boot check reads the signing key, and only alongside the secret', () => {
  expect([importing('contributorsKey'), sources.filter(file => /\bcontributorsKey\b/.test(readFileSync(join(src, file), 'utf8')) && /cwa\??\.contributorsKey|config\??\.contributorsKey/.test(readFileSync(join(src, file), 'utf8')))]).toEqual([['runtime/server/collaboration-server.ts'], ['runtime/server/collaboration-server.ts']])
})

test('only the owner\'s record of what each window changed works out whom a save names', () => {
  expect(importing('contributorsOf')).toEqual(['runtime/server/owner/unsaved.ts'])
})

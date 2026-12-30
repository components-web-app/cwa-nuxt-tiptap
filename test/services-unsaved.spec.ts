import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { importsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))

test('only the fence keeps or takes a window\'s record of its unsaved words, so no two sessions ever hold one', () => {
  const importers = sources.filter(file => importsOf(join(src, file)).some(({ name }) => ['keepRecord', 'keepRecordsOf', 'takeRecord'].includes(name)))

  expect(importers).toEqual(['runtime/co-editing/fence.ts'])
})

test('only a field\'s session keeps or reads the grants of the editor IDs its tab was issued', () => {
  const importers = sources.filter(file => importsOf(join(src, file)).some(({ name }) => ['keepGrant', 'grantOf'].includes(name)))

  expect(importers).toEqual(['runtime/co-editing/text-session.ts'])
})

test('only the owner keeps who typed since a save, and only a relay or the owner\'s server keeps its windows\' typists', () => {
  const importing = (name: string) => sources.filter(file => importsOf(join(src, file)).some(imported => imported.name === name))

  expect([importing('createClaims'), importing('createTypists').filter(file => !['runtime/server/owner/server.ts', 'runtime/server/relay/relay.ts'].includes(file))]).toEqual([['runtime/server/owner/owner.ts'], []])
})

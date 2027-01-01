import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { callsOf, importsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
const calling = (...names: string[]) => sources.filter(file => callsOf(join(src, file)).some(callee => names.some(name => callee === name || callee.endsWith(`.${name}`))))
const importing = (name: string) => sources.filter(file => importsOf(join(src, file)).some(imported => imported.name === name))

test('state goes into a doc only through the room entry, a copy, or a window\'s own words as it rejoins or keeps them', () => {
  expect(calling('applyUpdate', 'applyUpdateV2')).toEqual(['runtime/co-editing/copy.ts', 'runtime/co-editing/fence.ts', 'runtime/co-editing/keep-onto.ts', 'runtime/server/text/room-entry.ts'])
})

test('a doc is made only as a copy, a window\'s join or a seed', () => {
  expect(calling('new Y.Doc', 'new Doc')).toEqual(['runtime/co-editing/copy.ts', 'runtime/co-editing/socket.ts', 'runtime/server/text/y-document.ts'])
})

test('only the owner makes its room entry, and only a relay\'s ops put an unlock\'s edit into its room', () => {
  expect([importing('createRoomEntry'), importing('unlockInto')]).toEqual([['runtime/server/owner/owner.ts'], ['runtime/server/relay/ops.ts']])
})

test('only the server makes its own copies of a text\'s state', () => {
  expect(importing('forkOf').filter(file => !file.startsWith('runtime/server/'))).toEqual([])
})

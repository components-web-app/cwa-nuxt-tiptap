import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { callArgumentsOf, callsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
const calling = (name: string) => sources.flatMap(file => callsOf(join(src, file)).filter(callee => callee === name || callee.endsWith(`.${name}`)).map(() => file))

test('only a relay\'s held text and the owner listen on a text\'s op channel, so each hears it in one inbox', () => {
  const listening = sources.filter(file => callArgumentsOf(join(src, file)).some(({ callee, args }) => callee.endsWith('.listen') && args[0]?.endsWith('.op')))

  expect(listening).toEqual(['runtime/server/owner/owner.ts', 'runtime/server/relay/held.ts'])
})

test('only a relay\'s held text, a session, an admin\'s request and the owner keep an inbox of what they hear', () => {
  expect([...new Set(calling('createInbox'))]).toEqual(['runtime/server/hooks/auth.ts', 'runtime/server/operations/entry.ts', 'runtime/server/owner/messages.ts', 'runtime/server/relay/held.ts'])
})

test('a window\'s messages reach the relay only from its session\'s inbox or an admin\'s request, each once its join is in', () => {
  expect(calling('relay.heard')).toEqual(['runtime/server/hooks/join.ts', 'runtime/server/operations/entry.ts'])
})

test('a Redis gap is heard once by each relay and once by each owner', () => {
  expect(calling('onGap')).toEqual(['runtime/server/owner/owner.ts', 'runtime/server/relay/relay.ts'])
})

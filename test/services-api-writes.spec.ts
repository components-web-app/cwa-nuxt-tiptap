import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { callsOf, importsOf } from './utils/source-rules'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
const server = sources.filter(file => file.startsWith('runtime/server/'))
const importing = (name: string) => sources.filter(file => importsOf(join(src, file)).some(imported => imported.name === name))
const calling = (files: string[], called: (name: string) => boolean) => files.filter(file => callsOf(join(src, file)).some(called))

test('only the owning server makes the proxy, and hands it to the owner, whose requests alone send through it', () => {
  expect([importing('createProxy'), importing('createRequests')]).toEqual([['runtime/server/owner/server.ts'], ['runtime/server/owner/owner.ts']])
})

test('only the owner\'s requests make the API writes, so every write reaches the proxy through them', () => {
  expect(importing('createApiWrites')).toEqual(['runtime/server/owner/requests.ts'])
})

test('only the proxy packs a request for another server, and only the relay runs one', () => {
  expect([importing('compressRelay'), importing('createRelayWrites'), importing('serveRelayWrites')]).toEqual([['runtime/server/saving/proxy.ts'], ['runtime/server/relay/relay.ts'], ['runtime/server/relay/relay.ts']])
})

test('on the server only the relay\'s writes, the access check and a window\'s load call the API\'s fetch, and only the API fetch sends it', () => {
  expect([calling(server, name => name === 'fetch'), calling(server, name => name.endsWith('.raw'))]).toEqual([['runtime/server/access/text-of.ts', 'runtime/server/hooks/load.ts', 'runtime/server/linking/relay-write.ts'], ['runtime/server/saving/api.ts']])
})

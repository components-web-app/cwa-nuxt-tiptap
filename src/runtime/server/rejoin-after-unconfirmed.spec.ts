import { afterEach, describe, expect, test, vi } from 'vitest'
import { Hocuspocus } from '@hocuspocus/server'
import * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../co-editing/protocol'
import type { Messages } from '../co-editing/protocol'
import { createFakeCwaApi } from '../../../test/utils/fake-cwa-api'
import { fakeApi, HOST, LIVE, roomOf, serve, texts, type, until } from '../../../test/utils/site-collaboration'
import type { FakeCwaApi } from '../../../test/utils/fake-cwa-api'
import { encodeBlob, TEST_SECRET } from '../../../test/utils/signed-blobs'
import { deferred } from '../../../test/utils/deferred'
import * as encoding from 'lib0/encoding'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { REDIS_REASON, UNAPPLIED_REASON } from '../co-editing/shared-text'
import type { Issued } from '../co-editing/shared-text'
import { createGrants, GRANT_MS } from './access/grants'
import type { GrantScope } from './access/grants'
import { seedClientId } from './text/y-document'
import { namesOf } from './owner/names'
import { personKey, RECHECK_MS } from './access/access'
import type { Collaboration } from './collaboration'

const issuing = vi.hoisted(() => ({ next: [] as number[] }))
const site = vi.hoisted(() => ({ fake: undefined as unknown as FakeCwaApi, settings: {} as Record<string, unknown>, linking: undefined as undefined | (() => Promise<never>), lone: undefined as undefined | { redis: import('./owner/ports').Redis } }))

vi.mock('#imports', () => ({ useNitroApp: () => ({ hooks: { callHook: async () => {} } }), useRuntimeConfig: () => ({ cwa: site.settings }) }))
vi.mock('@cwa/nuxt/server', async () => ({ createCwaServerFetch: (await import('../../../test/utils/site-collaboration')).serverFetchOver(() => site.fake) }))
vi.mock('./linking/lone-redis', async (original) => {
  const real = await original<typeof import('./linking/lone-redis')>()
  return { ...real, createLoneRedis: (...given: Parameters<typeof real.createLoneRedis>) => site.lone = real.createLoneRedis(...given) }
})
vi.mock('./access/grants', async (original) => {
  const real = await original<typeof import('./access/grants')>()
  return { ...real, newClientId: () => issuing.next.shift() ?? real.newClientId() }
})
vi.mock('./text/fork', async (original) => {
  const real = await original<typeof import('./text/fork')>()
  return {
    ...real,
    forkOf: (...given: Parameters<typeof real.forkOf>) => {
      const queued = issuing.next.splice(0)
      try {
        return real.forkOf(...given)
      }
      finally {
        issuing.next.unshift(...queued)
      }
    },
  }
})
vi.mock('./linking/linked-servers', async original => ({ ...await original<object>(), linkServers: (...given: unknown[]) => site.linking?.() ?? original<{ linkServers: (...given: unknown[]) => unknown }>().then(({ linkServers }) => linkServers(...given)) }))

const running: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map(stop => stop()))
  site.settings = {}
  site.linking = undefined
  issuing.next = []
})

const DRAFT = `${LIVE}-draft-1`
const TEXT = { site: HOST, iri: LIVE, field: 'html' }

function rowOf(html: string, gen = 0) {
  return { state: encodeBlob({ y: texts.seed(html), gen, lineage: 'lineage-1', term: 1, server: 'earlier', ops: 0 }, texts.hash(html), TEXT), htmlHash: texts.hash(html), version: 1 }
}

function drafted(gen = 0) {
  const fake = createFakeCwaApi({ iri: LIVE, live: { html: '<p>Live</p>', version: 1 }, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 }, publishable: true })
  fake.api.state = rowOf('<p>Live</p>', gen)
  fake.api.draftState = rowOf('<p>Draft</p>', gen)
  return fake
}

async function start(html = '<p>Start</p>', fake = fakeApi(html)) {
  site.fake = fake
  const { createCollaboration } = await import('./collaboration')
  const collaboration = await createCollaboration(TEST_SECRET)
  const sockets = await serve(collaboration)
  running.push(async () => {
    await sockets.stop()
    await collaboration.stop()
  })
  const writes = () => site.fake.api.requests.filter(({ method }) => method !== 'GET')
  const stored = () => site.fake.api.live.html
  return { collaboration, writes, stored, ...sockets }
}

async function typed(world: Awaited<ReturnType<typeof start>>, cookie = 'session=a', html = '<p>Start typed</p>') {
  const window = await world.open(cookie)
  await world.synced(window)
  type(window, html)
  return window
}

const told = (window: { told: Messages['toWindow'][] }, type: string) => window.told.filter(message => message.type === type)

function keepFrom(window: HocuspocusProvider, opId: string) {
  return encodeMessage('fromWindow', { type: 'start', opId, op: { kind: 'keep', room: roomOf(), update: Y.encodeStateAsUpdate(window.document), seen: Y.encodeSnapshot(Y.snapshot(window.document)) } })
}

async function answersLocks(window: HocuspocusProvider) {
  window.on('stateless', ({ payload }: { payload: string }) => {
    const message = decodeMessage('toWindow', payload)
    message?.type === 'lock' && window.sendStateless(encodeMessage('fromWindow', { type: 'locked', opId: message.opId, seen: Y.encodeSnapshot(Y.snapshot(window.document)), sv: Y.encodeStateVector(window.document) }))
  })
  return window
}

describe('a window closed as unconfirmed while the API was down, rejoining once it is back', { timeout: 30_000 }, () => {
  test.each([['with the other window closed as unconfirmed too', true]])('%s gets its hello, its Keep mine answered, and its typing into the room', async (_, bothDown) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] })
    try {
      const world = await start()
      const bob = await world.open('session=b')
      await world.synced(bob)
      const alice = await typed(world, 'session=a', '<p>Start one two three four five</p>')
      await until(() => texts.toHtml(bob.document).includes('five'))
      site.fake.api.down = true
      const bobRefused = { ...site.fake.api.refuse }
      bothDown || (site.fake.api.refuse = bobRefused)
      vi.advanceTimersByTime(RECHECK_MS)
      await new Promise(resolve => setTimeout(resolve, 100))
      vi.advanceTimersByTime(RECHECK_MS)
      await until(() => !!alice.closedWith)
      await until(() => !texts.toHtml(bob.document).includes('five') || !!bob.closedWith)
      site.fake.api.down = false
      const back = await answersLocks(await world.open('session=a'))
      await world.synced(back)
      const bobBack = bob.closedWith ? await answersLocks(await world.open('session=b')) : bob
      await world.synced(bobBack)

      back.sendStateless(encodeMessage('fromWindow', { type: 'hello' }))
      await until(() => told(back, 'hello').length > 0, 5000).catch(() => {})
      const hello = told(back, 'hello').length
      texts.replace(back.document, '<p>Start one two three four five</p>')
      back.sendStateless(keepFrom(back, 'keep-1'))
      await until(() => back.told.some(message => (message.type === 'unlock' || message.type === 'fail') && message.opId === 'keep-1'), 8000).catch(() => {})
      const answered = back.told.filter(message => 'opId' in message && message.opId === 'keep-1').map(message => message.type)
      texts.replace(back.document, '<p>Start one two three four five six</p>')
      await until(() => texts.toHtml(bobBack.document).includes('six'), 5000).catch(() => {})

      expect([alice.closedWith, !!bob.closedWith, hello, answered.includes('unlock') || answered.includes('fail'), texts.toHtml(bobBack.document)]).toEqual(['cwa:closed', bothDown, 1, true, '<p>Start one two three four five six</p>'])
    }
    finally {
      vi.useRealTimers()
    }
  })
})

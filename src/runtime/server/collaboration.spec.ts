import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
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
import { TRY_AGAIN_REASON, UNAPPLIED_REASON } from '../co-editing/shared-text'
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

describe('joining a text\'s one room', { timeout: 20_000 }, () => {
  test('3: a window on the published text and one on its draft join the one room named by the published IRI, loaded from the draft\'s row, and see each other\'s typing', async () => {
    const world = await start('', drafted())
    const live = await world.open('session=a')
    const draft = await world.open('session=b')
    await world.synced(live)
    await world.synced(draft)
    const loaded = texts.toHtml(live.document)

    type(live, '<p>Draft typed</p>')
    await until(() => texts.toHtml(draft.document) === '<p>Draft typed</p>')

    expect(loaded).toBe('<p>Draft</p>')
  })

  test('a room named by the draft\'s IRI is refused, since a text is named by its published IRI', async () => {
    const world = await start('', drafted())
    const window = await world.open('session=a', { name: `${HOST}${DRAFT}#html@0` })

    await until(() => window.refused)
  })

  test('two sessions of one room on one socket are two windows: closing one leaves the other\'s still joined to the relay', async () => {
    const world = await start('', drafted())
    const one = await world.open('session=a')
    await world.synced(one)
    const two = await world.open('session=a', { socket: one })
    await world.synced(two)

    one.destroy()
    await new Promise(resolve => setTimeout(resolve, 50))
    two.sendStateless(JSON.stringify({ flush: 'f-1' }))
    await until(() => two.heard.some(payload => payload.includes('"flushed":"f-1"')))

    expect(JSON.parse(two.heard.find(payload => payload.includes('"flushed"'))!).saved?.html).toBe('<p>Draft</p>')
  })

  test('a window joining a gen above its text\'s row is told the row\'s gen and closed', async () => {
    const world = await start('', drafted(2))
    const window = await world.open('session=a', { name: roomOf(LIVE, 5) })

    await until(() => window.told.some(message => message.type === 'lineage'))

    expect([window.told, window.closedWith]).toEqual([[{ type: 'lineage', gen: 2 }], 'cwa:lineage'])
  })

  test('a window joining a gen above the one Redis remembers for its text is told that gen and closed', async () => {
    const world = await start('', drafted(2))
    await site.lone!.redis.set(namesOf(TEXT).gen, '7')
    const window = await world.open('session=a', { name: roomOf(LIVE, 9) })

    await until(() => window.told.some(message => message.type === 'lineage'))

    expect(window.told[0]).toEqual({ type: 'lineage', gen: 7 })
  })

  test('windows joining a gen above its text\'s row together are each told the row\'s gen and closed', async () => {
    const world = await start('', drafted(2))
    const first = await world.open('session=a', { name: roomOf(LIVE, 5) })
    const second = await world.open('session=b', { name: roomOf(LIVE, 5) })

    await until(() => !!first.closedWith && !!second.closedWith)

    expect([first.told, first.closedWith, second.told, second.closedWith]).toEqual([[{ type: 'lineage', gen: 2 }], 'cwa:lineage', [{ type: 'lineage', gen: 2 }], 'cwa:lineage'])
  })

  test.each([
    ['two above', 4],
    ['2^31 - 1, far above', 2 ** 31 - 1],
  ])('a window joining a gen %s the newest its text is known at joins, is told that gen and closed, and the text stays on it', async (_, gen) => {
    const world = await start('', drafted(2))
    const window = await world.open('session=a', { name: roomOf(LIVE, gen) })

    await until(() => !!window.closedWith)
    const again = await world.open('session=a', { name: roomOf(LIVE, 2) })
    await world.synced(again)

    expect([window.refused, window.told, window.closedWith, await site.lone!.redis.get(namesOf(TEXT).gen), texts.toHtml(again.document)]).toEqual([false, [{ type: 'lineage', gen: 2 }], 'cwa:lineage', '2', '<p>Draft</p>'])
  })

  test('a window whose text\'s gen Redis cannot read as its room loads is refused as Redis lost, and joins when it tries again', async () => {
    const world = await start()
    const redis = site.lone!.redis
    const get = redis.get.bind(redis)
    let down = true
    redis.get = (key) => {
      if (key !== namesOf(TEXT).gen || !down) {
        return get(key)
      }
      down = false
      return Promise.reject(new Error('Connection is closed.'))
    }
    const first = await world.open('session=a')
    await until(() => first.refused)

    const again = await world.open('session=a')
    await world.synced(again)

    expect([first.refusedWith, texts.toHtml(again.document)]).toEqual([TRY_AGAIN_REASON, '<p>Start</p>'])
  })

  test('37: a window joining a gen older than its text\'s row is told the row\'s gen and closed', async () => {
    const world = await start('', drafted(2))
    const window = await world.open('session=a', { name: roomOf(LIVE, 1) })

    await until(() => window.told.some(message => message.type === 'lineage'))

    expect([window.told, window.closedWith]).toEqual([[{ type: 'lineage', gen: 2 }], 'cwa:lineage'])
  })
})

describe('the site\'s Hocuspocus, on the owner, relay and pipeline', { timeout: 20_000 }, () => {
  test('a window\'s typing is saved through the text\'s owner, as the typist, as one write of its HTML and state', async () => {
    const world = await start()
    const before = world.writes().length

    await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')

    const saves = world.writes().slice(before).filter(({ request }) => !request.includes('collaboration_states'))
    expect([saves.map(({ cookie, method }) => [cookie, method]), site.fake.api.stateOf(LIVE)?.forVersion]).toEqual([[['session=a', 'PATCH']], site.fake.api.live.version])
  })

  test('with its log on, the server writes a line as a window opens and closes, as its typing is saved and as its text unloads, with no cookie or text', async () => {
    site.settings = { collaborationLog: true }
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const world = await start()
    const window = await typed(world, 'session=secret')
    await until(() => world.stored() === '<p>Start typed</p>')
    await world.close(window)
    await until(() => info.mock.calls.some(([line]) => String(line).includes(' unloaded ')))
    const lines = info.mock.calls.map(([line]) => String(line))

    expect([[' opened ', ' saved ', ' closed '].map(event => lines.some(line => line.includes(event))), lines.filter(line => /secret|typed/.test(line))]).toEqual([[true, true, true], []])
  })

  test('a window\'s flush is answered, to that window, with the stored item once the save holding its typing lands', async () => {
    const world = await start()
    const window = await typed(world)
    const other = await world.open('session=b')
    await world.synced(other)

    window.sendStateless(JSON.stringify({ flush: 'f-1' }))
    await until(() => window.heard.some(payload => payload.includes('"flushed":"f-1"')))

    const answer = JSON.parse(window.heard.find(payload => payload.includes('"flushed"'))!)
    expect([answer.saved?.html, world.stored(), other.heard.some(payload => payload.includes('"flushed"'))]).toEqual(['<p>Start typed</p>', '<p>Start typed</p>', false])
  })

  test('leaving with typing unsaved saves it at once, as the one who leaves, never as who stays', async () => {
    const world = await start()
    const stays = await world.open('session=b')
    await world.synced(stays)
    const leaves = await typed(world, 'session=a', '<p>Start left</p>')
    await new Promise(resolve => setTimeout(resolve, 50))

    await world.close(leaves)
    await until(() => world.stored() === '<p>Start left</p>')

    expect(world.writes().filter(({ request }) => !request.includes('collaboration_states')).map(({ cookie }) => cookie)).toEqual(['session=a'])
  })

  test('a window the API does not let edit the text, or one that names another site\'s room, is refused', async () => {
    const world = await start()
    site.fake.api.roles['session=visitor'] = 'anonymous'
    const visitor = await world.open('session=visitor')
    const elsewhere = await world.open('session=a', { name: `other.test${LIVE}#html@0` })

    await until(() => visitor.refused && elsewhere.refused)

    expect([visitor.synced, elsewhere.synced, visitor.pair]).toEqual([false, false, undefined])
  })

  async function barring() {
    const world = await start()
    const stays = await world.open('session=b')
    await world.synced(stays)
    const redis = site.lone!.redis
    const publish = redis.publish.bind(redis)
    const told: Messages['op'][] = []
    redis.publish = (channel, message) => {
      channel === namesOf(TEXT).op && told.push(decodeMessage('op', message)!)
      return publish(channel, message)
    }
    const barred = () => told.filter((message): message is Extract<Messages['op'], { type: 'barred' }> => message.type === 'barred')
    const ask = () => world.collaboration.issue({ site: HOST, cookie: 'session=a', iri: LIVE, field: 'html', gen: 0, address: '127.0.0.1' })
    return { world, barred, ask, told }
  }

  test('someone signed out who asks for an editor ID again is told to the text\'s relays, so their windows still leaving the text save nothing more as them', async () => {
    const { barred, ask } = await barring()
    site.fake.api.users['session=a'] = null

    const issued = await ask()
    await until(() => barred().length > 0)

    expect([issued, barred()]).toEqual(['refused', [{ type: 'barred', term: 0, person: personKey(HOST, 'session=a') }]])
  })

  test.each([
    ['a server error', 'unreachable', async () => {
      site.fake.api.down = true
    }],
    ['no network', 'unreachable', async () => {
      site.fake.handle = () => {
        throw new Error('down')
      }
    }],
    ['too many refused asks from its address', 'unreachable', async (collaboration: Collaboration) => {
      site.fake.api.users['session=x'] = null
      for (let at = 0; at < 300; at++) {
        await collaboration.issue({ site: HOST, cookie: 'session=x', iri: LIVE, field: 'html', gen: 0, address: '127.0.0.1' })
      }
    }],
  ])('an ask for an editor ID that meets %s tells no relay of that person, so their windows still leaving the text are saved as them', async (_, answered, given) => {
    const { world, barred, ask } = await barring()
    await given(world.collaboration)

    const issued = await ask()
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([issued, barred().filter(({ person }) => person === personKey(HOST, 'session=a'))]).toEqual([answered, []])
  })

  test('a window the API refuses as it comes back is told to its text\'s relays, so that person\'s windows still leaving the text save nothing more as them', async () => {
    const { world, barred } = await barring()
    site.fake.api.roles['session=a'] = 'user'
    const refused = await world.open('session=a')

    await until(() => refused.refused && barred().length > 0)

    expect(barred()).toEqual([{ type: 'barred', term: 0, person: personKey(HOST, 'session=a') }])
  })

  test('someone whose access the recheck takes away while a window of theirs is still joining the text is told to the text\'s relays, so their windows still leaving it save nothing more as them', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] })
    try {
      const { world, barred } = await barring()
      const redis = site.lone!.redis
      const get = redis.get.bind(redis)
      const joining = deferred()
      let held = false
      redis.get = (key: string) => key === namesOf(TEXT).lock && !held ? (held = true, joining.promise.then(() => get(key))) : get(key)
      await world.open('session=a')
      await until(() => held)
      site.fake.api.roles['session=a'] = 'user'

      vi.advanceTimersByTime(RECHECK_MS)
      await until(() => barred().length > 0)
      joining.resolve()

      expect(barred()).toEqual([{ type: 'barred', term: 0, person: personKey(HOST, 'session=a') }])
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('a window the API cannot confirm for two rechecks in a row has its unsaved typing sent to be taken out, then is closed to join again, with nobody refused or barred', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] })
    try {
      const { world, barred, told } = await barring()
      const window = await world.open('session=a')
      await world.synced(window)
      site.fake.api.down = true
      type(window, '<p>Start mine</p>')
      await until(() => told.some(message => message.type === 'typed'))
      const asks = () => site.fake.api.requests.filter(({ request }) => request.includes('collaboration_states')).length
      const before = asks()
      let takenOutFirst: boolean | undefined
      window.on('close', () => takenOutFirst ??= told.some(message => message.type === 'refused'))

      vi.advanceTimersByTime(RECHECK_MS)
      await until(() => asks() > before)
      vi.advanceTimersByTime(RECHECK_MS)
      await until(() => !!window.closedWith)

      expect([window.refused, window.closedWith, takenOutFirst, told.filter(message => message.type === 'left'), barred()]).toEqual([false, 'cwa:closed', true, [], []])
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('a window whose typing the API refuses to save is told it is refused, so it goes read-only at once', async () => {
    const world = await start()
    const window = await world.open('session=a')
    await world.synced(window)
    site.fake.api.roles['session=a'] = 'anonymous'
    type(window, '<p>Start refused</p>')

    await until(() => window.refused)
  })

  test('a restore started over a window\'s room locks the text, goes ahead, and unlocks it once done', async () => {
    const world = await start()
    const window = await world.open('session=a')
    await world.synced(window)
    window.on('stateless', ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as { type?: string, opId?: string }
      message.type === 'lock' && window.sendStateless(encodeMessage('fromWindow', { type: 'locked', opId: message.opId!, seen: Y.encodeSnapshot(Y.snapshot(window.document)), sv: Y.encodeStateVector(window.document) }))
    })

    window.sendStateless(encodeMessage('fromWindow', { type: 'start', opId: 'op-1', op: { kind: 'restore', iri: LIVE, targetIri: LIVE } }))
    await until(() => window.told.some(message => message.type === 'go'))
    window.sendStateless(encodeMessage('fromWindow', { type: 'done', opId: 'op-1', ok: true }))
    await until(() => window.told.some(message => message.type === 'unlock'))

    expect(window.told.map(({ type }) => type)).toEqual(['lock', 'go', 'unlock'])
  })

  test('a plain request from the admin starts an action and is answered go, and its done once the text unlocks', async () => {
    const world = await start()
    const window = await typed(world)
    window.on('stateless', ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as { type?: string, opId?: string }
      message.type === 'lock' && window.sendStateless(encodeMessage('fromWindow', { type: 'locked', opId: message.opId!, seen: Y.encodeSnapshot(Y.snapshot(window.document)), sv: Y.encodeStateVector(window.document) }))
    })

    const started = await world.collaboration.operate({ site: 'site.test', cookie: 'session=admin', iri: LIVE, field: 'html', closed: new Promise(() => {}), body: { type: 'start', opId: 'op-1', op: { kind: 'restore', iri: LIVE, targetIri: LIVE }, gen: 0 } })
    const typedFirst = world.stored()
    const done = await world.collaboration.operate({ site: 'site.test', cookie: 'session=admin', iri: LIVE, field: 'html', closed: new Promise(() => {}), body: { type: 'done', opId: 'op-1', ok: true, gen: 0 } })

    expect([started, typedFirst, done]).toEqual([{ go: true }, '<p>Start typed</p>', { done: true }])
  })

  test('a cwa:* key in the shared text changes nothing anyone reads', async () => {
    const world = await start()
    const window = await world.open('session=a')
    await world.synced(window)
    const heard = window.heard.length

    window.document.transact(() => {
      ;['cwa:outside', 'cwa:records', 'cwa:lock'].forEach(name => window.document.getMap(name).set('since', { theirs: '<p>Not this</p>', held: { reason: 'publishing', until: Date.now() + 60_000 } }))
    })
    type(window, '<p>Start typed</p>')
    await until(() => world.stored() === '<p>Start typed</p>')

    expect([world.stored(), window.told.filter(({ type }) => type !== 'saved'), window.heard.slice(heard).every(payload => /^\{"(saving|saved|failed)"/.test(payload))]).toEqual(['<p>Start typed</p>', [], true])
  })

  test('a Redis the server cannot set up still lets the collaboration be made and save, so it is never made broken for good', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    site.linking = () => Promise.reject(new Error('ECONNREFUSED'))
    const world = await start()

    await typed(world)

    await until(() => world.stored() === '<p>Start typed</p>')
  })

  test('52: a server with no Redis whose save meets a row another server wrote at a term as high warns once, naming NUXT_CWA_REDIS_URL, and still saves the typing', { timeout: 40_000 }, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    site.linking = () => Promise.reject(new Error('ECONNREFUSED'))
    const world = await start()
    const window = await world.open('session=a')
    await world.synced(window)
    const row = site.fake.api.stateOf(LIVE)!
    site.fake.api.state = { ...row, state: encodeBlob({ y: texts.seed('<p>Start</p>'), gen: 0, lineage: 'lineage-1', term: 9, server: 'other', ops: 0 }, row.htmlHash, TEXT), version: row.version + 1 }

    type(window, '<p>Start typed</p>')

    await until(() => warn.mock.calls.some(([message]) => String(message).startsWith('[@cwa/nuxt-tiptap]') && String(message).includes('NUXT_CWA_REDIS_URL')))
    await until(() => world.stored() === '<p>Start typed</p>', 20_000)

    expect(warn.mock.calls.filter(([message]) => String(message).includes('NUXT_CWA_REDIS_URL'))).toHaveLength(1)
  })

  test('a room keeps the words erased in it, so a refused typist\'s erase can be put back', async () => {
    const world = await start()
    const window = await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')
    type(window, '<p>Start</p>')
    const room = world.collaboration.hocuspocus.documents.get(roomOf(LIVE))!
    await until(() => texts.toHtml(room) === '<p>Start</p>')
    const kept = [...room.store.clients.values()].flat().filter((struct): struct is Y.Item => struct instanceof Y.Item && struct.deleted && struct.content instanceof Y.ContentString)

    expect(kept.map(({ content }) => (content as Y.ContentString).str).join('')).toContain('typed')
  })

  test('the provider\'s flushDelay is never set, on the server or in the browser', async () => {
    const world = await start()
    const src = fileURLToPath(new URL('../../', import.meta.url))
    const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => /\.(?:ts|vue)$/.test(file) && !file.endsWith('.spec.ts'))

    expect([world.collaboration.hocuspocus.configuration.flushDelay, sources.filter(file => readFileSync(join(src, file), 'utf8').includes('flushDelay'))]).toEqual([new Hocuspocus().configuration.flushDelay, []])
  })
})

describe('a window\'s update, on the site\'s Hocuspocus', { timeout: 20_000 }, () => {
  const words = (doc: Y.Doc) => (doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
  const html = (doc: Y.Doc) => texts.toHtml(doc)
  const room = (world: Awaited<ReturnType<typeof start>>) => world.collaboration.hocuspocus.documents.get(roomOf(LIVE))!

  function copyAs(client: number, from: Y.Doc) {
    const doc = new Y.Doc()
    doc.clientID = client
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(from))
    return doc
  }

  function sendUpdate(window: HocuspocusProvider, update: Uint8Array) {
    const encoder = encoding.createEncoder()
    encoding.writeVarString(encoder, window.effectiveName)
    encoding.writeVarUint(encoder, 0)
    syncProtocol.writeUpdate(encoder, update)
    window.configuration.websocketProvider.send(encoding.toUint8Array(encoder))
  }

  async function twoWindows() {
    const world = await start()
    const typist = await world.open('session=a')
    const other = await world.open('session=b')
    await world.synced(typist)
    await world.synced(other)
    words(typist.document).insert(5, ' abc')
    await until(() => html(other.document) === '<p>Start abc</p>')
    return { world, typist, other }
  }

  test('an update whose items wait for items the room lacks is refused with its own close, and the co-editor\'s next typing reaches everyone and is saved', async () => {
    const { world, typist, other } = await twoWindows()
    const ahead = copyAs(typist.document.clientID, other.document)
    words(ahead).insert(9, 'X')
    const after = copyAs(other.document.clientID, ahead)
    words(after).insert(10, 'more')

    sendUpdate(other, Y.encodeStateAsUpdate(after, Y.encodeStateVector(ahead)))
    await until(() => other.closedWith !== undefined)
    words(typist.document).insert(9, 'Y')
    await until(() => world.stored() === '<p>Start abcY</p>')

    expect([other.closedWith, html(room(world)), room(world).store.pendingStructs]).toEqual([UNAPPLIED_REASON, '<p>Start abcY</p>', null])
  })

  test('an update deleting items the room lacks is refused with its own close, and the co-editor\'s next typing is kept and saved', async () => {
    const { world, typist, other } = await twoWindows()
    const ahead = copyAs(typist.document.clientID, other.document)
    words(ahead).insert(9, 'qwerty')
    words(ahead).delete(9, 6)

    sendUpdate(other, Y.encodeStateAsUpdate(ahead, Y.encodeStateVector(ahead)))
    await until(() => other.closedWith !== undefined)
    words(typist.document).insert(9, ' hello!')
    await until(() => world.stored() === '<p>Start abc hello!</p>')

    expect([other.closedWith, html(room(world)), room(world).store.pendingDs]).toEqual([UNAPPLIED_REASON, '<p>Start abc hello!</p>', null])
  })

  test('a rejoin naming its old doc\'s editor ID and grant merges the words that doc typed offline, saved as its person', async () => {
    const world = await start()
    const first = await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')
    await world.close(first)
    words(first.document).insert(0, 'offline ')

    const again = await world.open('session=a', { pairs: [first.pair!] })
    await world.synced(again)
    Y.applyUpdate(again.document, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(again.document)), 'merged')
    await until(() => world.stored() === '<p>offline Start typed</p>')

    expect([again.closedWith, world.writes().filter(({ request }) => !request.includes('collaboration_states')).map(({ cookie }) => cookie)]).toEqual([undefined, ['session=a', 'session=a']])
  })

  test('another user\'s window sending those offline words has them refused with its own close, never as forbidden', async () => {
    const world = await start()
    const first = await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')
    await world.close(first)
    words(first.document).insert(0, 'offline ')

    const again = await world.open('session=b')
    await world.synced(again)
    Y.applyUpdate(again.document, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(again.document)), 'merged')
    await until(() => again.closedWith !== undefined)

    expect([again.closedWith, again.refused, html(room(world)), world.stored()]).toEqual([UNAPPLIED_REASON, false, '<p>Start typed</p>', '<p>Start typed</p>'])
  })

  test('an editor ID the server issued to one user takes no words from another user\'s window naming it, while that user\'s next window, signed in again or not, merges under it', async () => {
    const world = await start()
    site.fake.api.users['session=a2'] = '/_api/_/users/session=a'
    const first = await world.open('session=a')
    await world.synced(first)
    await world.close(first)
    words(first.document).insert(0, 'offline ')

    const other = await world.open('session=b', { pairs: [first.pair!] })
    await world.synced(other)
    sendUpdate(other, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(other.document)))
    await until(() => other.closedWith !== undefined)
    const again = await world.open('session=a2', { pairs: [first.pair!] })
    await world.synced(again)
    Y.applyUpdate(again.document, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(again.document)), 'merged')
    await until(() => world.stored() === '<p>offline Start</p>')

    expect([other.closedWith, other.refused, again.closedWith]).toEqual([UNAPPLIED_REASON, false, undefined])
  })

  test('the servers\' own editor IDs, the owner\'s and its seed\'s, are never issued, so a window\'s words under them are refused', async () => {
    const fake = fakeApi()
    fake.api.state = rowOf('<p>Start</p>')
    const world = await start('<p>Start</p>', fake)
    const owners = await world.open('session=b')
    const seeds = await world.open('session=b')
    await world.synced(owners)
    await world.synced(seeds)

    for (const [window, client] of [[owners, room(world).clientID], [seeds, seedClientId('<p>Start</p>')]] as const) {
      const ahead = Object.assign(copyAs(0, window.document), { clientID: client })
      words(ahead).insert(0, 'X')
      sendUpdate(window, Y.encodeStateAsUpdate(ahead, Y.encodeStateVector(window.document)))
    }
    await until(() => !!owners.closedWith && !!seeds.closedWith)

    expect([owners.closedWith, seeds.closedWith, html(room(world))]).toEqual([UNAPPLIED_REASON, UNAPPLIED_REASON, '<p>Start</p>'])
  })

  test('after the server restarts, a grant still names its editor ID for the user it was issued to, and for no one else', async () => {
    const before = await start()
    const first = await typed(before)
    await until(() => before.stored() === '<p>Start typed</p>')
    await before.close(first)
    words(first.document).insert(0, 'offline ')
    await Promise.all(running.splice(0).map(stop => stop()))
    const world = await start('<p>Start</p>', site.fake)

    const other = await world.open('session=b', { pairs: [first.pair!] })
    await world.synced(other)
    sendUpdate(other, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(other.document)))
    await until(() => other.closedWith !== undefined)
    const again = await world.open('session=a', { pairs: [first.pair!] })
    await world.synced(again)
    Y.applyUpdate(again.document, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(again.document)), 'merged')
    await until(() => world.stored() === '<p>offline Start typed</p>')

    expect([other.closedWith, again.closedWith]).toEqual([UNAPPLIED_REASON, undefined])
  })

  test('a rejoin whose kept grant is more than a week old still joins, and the merge of the words under it is refused with its own close', async () => {
    const world = await start()
    const first = await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')
    await world.close(first)
    words(first.document).insert(0, 'offline ')
    const client = first.document.clientID
    const scope = { site: HOST, iri: LIVE, field: 'html', gen: 0, user: '/_api/_/users/session=a' }
    const old = `${client}.${createGrants(TEST_SECRET).issue(scope, Date.now() - GRANT_MS - 1000, client).grant}`

    const again = await world.open('session=a', { pairs: [old] })
    await world.synced(again)
    Y.applyUpdate(again.document, Y.encodeStateAsUpdate(first.document, Y.encodeStateVector(again.document)), 'merged')
    await until(() => again.closedWith !== undefined)

    expect([again.closedWith, again.refused, html(room(world))]).toEqual([UNAPPLIED_REASON, false, '<p>Start typed</p>'])
  })

  test('an editor ID is issued with a grant for the text, field and gen it was asked for, named for the user its cookie names', async () => {
    const world = await start()
    issuing.next = [9]

    const issued = await world.collaboration.issue({ site: HOST, cookie: 'session=a', iri: LIVE, field: 'title', gen: 2, address: '127.0.0.1' }) as Issued
    const [, at, signature] = `9.${issued.grant}`.split('.')
    const verified = (scope: Partial<GrantScope>) => [...createGrants(TEST_SECRET).verified([{ clientId: 9, issuedAt: Number(at), signature: signature! }], { site: HOST, iri: LIVE, field: 'title', gen: 2, user: '/_api/_/users/session=a', ...scope }, Date.now())]

    expect([issued.clientId, verified({}), verified({ gen: 0 }), verified({ field: 'html' }), verified({ user: '/_api/_/users/session=b' })]).toEqual([9, [9], [], [], []])
  })

  test('two windows of one user are each issued their own editor ID, and both windows\' typing reaches the room and is saved as that user', async () => {
    const world = await start()
    const one = await world.open('session=a')
    const two = await world.open('session=a')
    await world.synced(one)
    await world.synced(two)

    words(one.document).insert(5, ' one')
    await until(() => html(two.document) === '<p>Start one</p>')
    words(two.document).insert(9, ' two')
    await until(() => world.stored() === '<p>Start one two</p>')

    expect([one.document.clientID !== two.document.clientID, one.closedWith, two.closedWith, [...new Set(world.writes().filter(({ request }) => !request.includes('collaboration_states')).map(({ cookie }) => cookie))]]).toEqual([true, undefined, undefined, ['session=a']])
  })

  test('an editor ID is answered with the user its cookie names, the caller\'s own, so the window keeps its unsaved words for that person alone', async () => {
    const world = await start()

    const [ann, ben] = await Promise.all(['session=a', 'session=b'].map(cookie => world.collaboration.issue({ site: HOST, cookie, iri: LIVE, field: 'html', gen: 0, address: '127.0.0.1' })))

    expect([(ann as { user?: string }).user, (ben as { user?: string }).user]).toEqual(['/_api/_/users/session=a', '/_api/_/users/session=b'])
  })

  test('an editor ID is issued after asking the API one thing, who the cookie names', async () => {
    const world = await start()
    const before = site.fake.api.requests.length

    const issued = await world.collaboration.issue({ site: HOST, cookie: 'session=a', iri: LIVE, field: 'html', gen: 0, address: '127.0.0.1' })

    expect([typeof issued, site.fake.api.requests.slice(before).map(({ request }) => request)]).toEqual(['object', ['/me']])
  })

  test.each([
    ['signed out', () => site.fake.api.users['session=a'] = null, 'refused'],
    ['the API refuses', () => site.fake.api.refuse['session=a'] = { all: 403 }, 'refused'],
    ['while the API answers with a server error', () => site.fake.api.down = true, 'unreachable'],
  ])('no editor ID is issued to someone %s', async (_, given, answer) => {
    const world = await start()
    given()

    expect(await world.collaboration.issue({ site: HOST, cookie: 'session=a', iri: LIVE, field: 'html', gen: 0, address: '127.0.0.1' })).toBe(answer)
  })

  test('no editor ID is issued to an address the API refused 300 times in the last minute, without asking the API, and the ask is told to try again later', async () => {
    const world = await start()
    site.fake.api.users['session=x'] = null
    const ask = (cookie: string) => world.collaboration.issue({ site: HOST, cookie, iri: LIVE, field: 'html', gen: 0, address: '192.0.2.9' })
    for (let failed = 0; failed < 300; failed++) {
      await ask('session=x')
    }
    const before = site.fake.api.requests.length

    expect([await ask('session=a'), site.fake.api.requests.length - before]).toEqual(['unreachable', 0])
  })

  test('a second window given the editor ID a window on the server already writes under is refused as an update the room would not take, and the first types on', async () => {
    const world = await start()
    issuing.next = [9, 9]
    const first = await world.open('session=a')
    await world.synced(first)

    const second = await world.open('session=a')
    await until(() => second.refused)
    words(first.document).insert(5, ' one')
    await until(() => world.stored() === '<p>Start one</p>')

    expect([second.refusedWith, second.synced, first.closedWith]).toEqual([UNAPPLIED_REASON, false, undefined])
  })

  test('a window given an editor ID another window on the server kept from an earlier join is refused as an update the room would not take', async () => {
    const world = await start()
    issuing.next = [9]
    const first = await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')
    await world.close(first)
    await until(() => world.collaboration.hocuspocus.getConnectionsCount() === 0)
    const keeping = await world.open('session=a', { pairs: [first.pair!] })
    await world.synced(keeping)
    issuing.next = [9]

    const other = await world.open('session=a')
    await until(() => other.refused)

    expect([other.refusedWith, keeping.closedWith]).toEqual([UNAPPLIED_REASON, undefined])
  })

  test('of two windows joining at once with one editor ID, one alone is let in', async () => {
    const world = await start()
    issuing.next = [9, 9]

    const windows = await Promise.all([world.open('session=a'), world.open('session=a')])
    await until(() => windows.every(window => window.synced || window.refused))

    expect(windows.map(window => window.refused).sort()).toEqual([false, true])
  })

  test('after the server restarts, a window with a new doc given the editor ID another typed under is closed before it syncs, and the room keeps its words', async () => {
    const before = await start()
    issuing.next = [9]
    await typed(before)
    await until(() => before.stored() === '<p>Start typed</p>')
    await Promise.all(running.splice(0).map(stop => stop()))
    const world = await start('<p>Start</p>', site.fake)
    issuing.next = [9]

    const again = await world.open('session=a')
    await until(() => again.closedWith !== undefined)

    expect([again.closedWith, again.synced, html(room(world))]).toEqual([UNAPPLIED_REASON, false, '<p>Start typed</p>'])
  })

  test('a window\'s own doc, joining again under its editor ID once it has left, syncs and types on', async () => {
    const world = await start()
    issuing.next = [9]
    const first = await typed(world)
    await until(() => world.stored() === '<p>Start typed</p>')
    await world.close(first)
    await until(() => world.collaboration.hocuspocus.getConnectionsCount() === 0)
    issuing.next = [9]

    const again = await world.open('session=a', { document: first.document })
    await world.synced(again)
    words(again.document).insert(0, 'more ')
    await until(() => world.stored() === '<p>more Start typed</p>')

    expect([again.refused, again.closedWith]).toEqual([false, undefined])
  })

  test('a window issued a 53-bit editor ID types, undoes, and is seen and saved, with its caret and relative positions read back whole', async () => {
    const wide = Number.MAX_SAFE_INTEGER
    const world = await start()
    issuing.next = [wide]
    const mine = await world.open('session=a')
    const other = await world.open('session=b')
    await world.synced(mine)
    await world.synced(other)

    const undo = new Y.UndoManager(words(mine.document), { captureTimeout: 0 })
    words(mine.document).insert(5, ' wide')
    words(mine.document).insert(10, ' gone')
    undo.undo()
    const at = Y.createRelativePositionFromTypeIndex(words(mine.document), 8)
    mine.awareness!.setLocalState({ user: { userId: '/_api/_/users/session=a', color: '#111' }, cursor: { anchor: Y.relativePositionToJSON(at), head: Y.relativePositionToJSON(at) } })
    await until(() => html(other.document) === '<p>Start wide</p>' && !!other.awareness!.getStates().get(wide)?.cursor)
    await until(() => world.stored() === '<p>Start wide</p>')
    const seen = other.awareness!.getStates().get(wide)!.cursor.anchor
    const index = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(seen), other.document)?.index

    expect([mine.document.clientID, room(world).store.clients.has(wide), at.item?.client, Y.decodeRelativePosition(Y.encodeRelativePosition(at)).item?.client, index, mine.closedWith]).toEqual([wide, true, wide, wide, 8, undefined])
  })

  test('Keep mine puts back words typed under editor IDs the server never issued, as the server\'s own edit', async () => {
    const world = await start()
    const window = await world.open('session=a')
    await world.synced(window)
    window.on('stateless', ({ payload }: { payload: string }) => {
      const message = JSON.parse(payload) as { type?: string, opId?: string }
      message.type === 'lock' && window.sendStateless(encodeMessage('fromWindow', { type: 'locked', opId: message.opId!, seen: Y.encodeSnapshot(Y.snapshot(window.document)), sv: Y.encodeStateVector(window.document) }))
    })
    const mine = copyAs(4_000_000_001, window.document)
    words(mine).insert(0, 'kept ')

    window.sendStateless(encodeMessage('fromWindow', { type: 'start', opId: 'op-1', op: { kind: 'keep', room: roomOf(LIVE), update: Y.encodeStateAsUpdate(mine), seen: Y.encodeSnapshot(Y.snapshot(window.document)) } }))
    await until(() => window.told.some(message => message.type === 'unlock'))
    await until(() => world.stored() === '<p>kept Start</p>')

    expect([window.closedWith, html(window.document)]).toEqual([undefined, '<p>kept Start</p>'])
  })
})

describe('a window\'s caret, on the site\'s Hocuspocus', { timeout: 20_000 }, () => {
  function sendAwareness(window: HocuspocusProvider, client: number, state: Record<string, unknown>) {
    const doc = new Y.Doc()
    doc.clientID = client
    const forged = new Awareness(doc)
    Array.from({ length: 5 }, () => forged.setLocalState(state))
    const encoder = encoding.createEncoder()
    encoding.writeVarString(encoder, window.effectiveName)
    encoding.writeVarUint(encoder, 1)
    encoding.writeVarUint8Array(encoder, encodeAwarenessUpdate(forged, [client]))
    forged.destroy()
    window.configuration.websocketProvider.send(encoding.toUint8Array(encoder))
  }

  test('each window sees the other\'s caret as the user it is, never one it claims or sets for another\'s editor ID', async () => {
    const world = await start()
    const ann = await world.open('session=a')
    const ben = await world.open('session=b')
    await world.synced(ann)
    await world.synced(ben)
    const userOf = (window: HocuspocusProvider, client: number) => (window.awareness!.getStates().get(client)?.user as { userId?: string, color?: string } | undefined)

    ann.awareness!.setLocalStateField('user', { userId: '/_api/_/users/session=a', color: '#111' })
    ben.awareness!.setLocalStateField('user', { userId: '/_api/_/users/session=a', color: '#222' })
    sendAwareness(ben, ann.document.clientID, { user: { userId: '/_api/_/users/session=b', color: '#333' } })
    await until(() => !!userOf(ann, ben.document.clientID) && !!userOf(ben, ann.document.clientID))
    await new Promise(resolve => setTimeout(resolve, 200))

    expect([userOf(ann, ben.document.clientID), userOf(ben, ann.document.clientID)]).toEqual([{ userId: '/_api/_/users/session=b', color: '#222' }, { userId: '/_api/_/users/session=a', color: '#111' }])
  })
})

test('no window or server sends or reads the outside question, the records, their marks, the busy hold or a save\'s intent', () => {
  const src = fileURLToPath(new URL('../../', import.meta.url))
  const sources = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(file => /\.(?:ts|vue)$/.test(file) && !file.endsWith('.spec.ts'))
  const old = /cwa:outside|cwa:records|readRecords|RecordsView|useCwaFieldSaver\(\)\.busy|saver\.busy|busy-hold|intent|HOLD_REASONS|takenOut|\{ ?records/

  expect(sources.filter(file => old.test(readFileSync(join(src, file), 'utf8')))).toEqual([])
})

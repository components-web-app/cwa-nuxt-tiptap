import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Extension } from '@hocuspocus/server'
import { DRAFT, fakeApi, LIVE, reaches, serve, TEXT, textOf, texts, type, until } from '../../../test/utils/site-collaboration'
import { ENDED_REASON, MOVED_REASON } from '../co-editing/shared-text'
import { httpError } from '../../../test/utils/http-error'
import { RECHECK_MS } from './access/access'
import { heldFor, readRecords } from '../co-editing/records'
import type { RecordsView } from '../co-editing/records'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import { ledgerOf, outsideOf, setLedger, viewOf } from './text/records'
import { mineOf } from './text/server-state'
import type { ServerStates } from './text/server-state'
import { silentServer } from '../../../test/utils/linked-states'
import * as Y from 'yjs'

const site = vi.hoisted(() => ({ fake: undefined as unknown as ReturnType<typeof import('../../../test/utils/site-collaboration').fakeApi>, settings: {} as Record<string, unknown>, link: undefined as unknown }))

vi.mock('#imports', () => ({ useNitroApp: () => ({ hooks: { callHook: async () => {} } }), useRuntimeConfig: () => ({ cwa: site.settings }) }))
vi.mock('@cwa/nuxt/server', () => ({ createCwaServerFetch: ({ cookie }: { cookie: string }) => site.fake.fetchFor(cookie) }))
vi.mock('./linking/linked-servers', async original => ({ ...await original<object>(), linkServers: async (...given: unknown[]) => site.link ?? (await original<{ linkServers: (...given: unknown[]) => unknown }>()).linkServers(...given) }))

const running: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map(stop => stop()))
  vi.useRealTimers()
  site.settings = {}
  site.link = undefined
})

async function start({ drafts = false } = {}) {
  site.fake = fakeApi('<p>Start</p>', { drafts })
  const { createCollaboration } = await import('./collaboration')
  const collaboration = createCollaboration()
  await collaboration.linked
  const contexts: { key: string, cookie?: string }[] = []
  const answered: string[] = []
  collaboration.hocuspocus.configuration.extensions.push({ async connected({ context }) {
    contexts.push(context)
  }, async onStateless({ payload }) {
    answered.push(payload)
  } } as Extension)
  const sockets = await serve(collaboration)
  running.push(async () => {
    await sockets.stop()
    await collaboration.stop()
  })
  const hocuspocus = collaboration.hocuspocus
  const writesFrom = (index: number) => site.fake.api.requests.slice(index).filter(({ method }) => method !== 'GET').map(({ cookie }) => cookie)
  const serverDoc = () => [...hocuspocus.documents.values()][0]!
  const serverRecords = () => collaboration.records(serverDoc())!
  const serverStates = () => collaboration.states(serverDoc())!
  const handled = (...payloads: string[]) => until(() => payloads.every(payload => answered.includes(payload)))
  return { collaboration, hocuspocus, contexts, serverDoc, serverRecords, serverStates, handled, writesFrom, ...sockets, ...site.fake }
}

function changesOf<T>(map: Y.Map<T>) {
  const changes: [string, string, unknown][] = []
  map.observe(event => event.changes.keys.forEach(({ action }, key) => changes.push([action, key, map.get(key)])))
  return changes
}

function holdChangesOf(states: ServerStates) {
  const changes: string[] = []
  let last = JSON.stringify(mineOf(states).holds)
  states.on('change', () => {
    const holds = JSON.stringify(mineOf(states).holds)
    holds !== last && changes.push(holds)
    last = holds
  })
  return changes
}

async function both({ drafts = false } = {}) {
  const world = await start({ drafts })
  const a = world.open('session=a')
  await world.synced(a)
  const b = world.open('session=b')
  await world.synced(b)
  await until(() => world.contexts.length === 2)
  await new Promise(resolve => setTimeout(resolve, 600))
  return { ...world, a, b, from: world.api.requests.length }
}

const stored = (html: string) => texts.serialize(texts.parse(html))
const waited = (window: { views: RecordsView[] }) => window.views.filter(view => view.waits || view.question).map(() => 'waited')

const MINUTES = 60_000
const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
const stopped = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const left = (hocuspocus: { documents: Map<string, { getConnectionsCount: () => number }> }) => until(() => [...hocuspocus.documents.values()].every(document => !document.getConnectionsCount()))

describe('whose cookie the site\'s server saves a text with', { timeout: 15_000 }, () => {
  test('a save goes out only with the cookie of somebody who typed since the last save, even when another window asks for one', async () => {
    const { a, b, api, writesFrom, from } = await both()
    type(a, '<p>Typed by A</p>')
    b.sendStateless(JSON.stringify({ flush: 'f' }))

    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(new Set(writesFrom(from))).toEqual(new Set(['session=a']))
  })

  test('a save the API refuses for one person never goes out with another\'s cookie, and only their own windows hear it failed', async () => {
    const { a, b, api, writesFrom, from } = await both()
    api.refuse['session=a'] = { writes: 403 }
    type(a, '<p>Typed by A</p>')

    await until(() => a.refused)
    await until(() => texts.toHtml(b.document) === stored('<p>Start</p>'))
    await new Promise(resolve => setTimeout(resolve, 800))
    expect([new Set(writesFrom(from)), b.heard.filter(message => message.includes('failed')), a.heard.filter(message => message.includes('failed')), api.live.html]).toEqual([new Set(['session=a']), [], [JSON.stringify({ failed: 403 })], '<p>Start</p>'])
    expect(JSON.parse(b.heard.at(-1)!)).toEqual({ saved: expect.objectContaining({ '@id': LIVE }) })
  })

  test('a save whose typist\'s access cannot be checked, as the API is down, is reported failed to every window, once for each try', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api, writesFrom, from } = await both()
    api.down = true
    type(a, '<p>Typed by A</p>')

    await until(() => b.heard.some(message => message === JSON.stringify({ failed: 0 })))
    await new Promise(resolve => setTimeout(resolve, 200))
    const tries = errors.mock.calls.filter(call => String(call[0]).includes('storeDocumentHooks')).length
    expect([a, b].map(window => window.heard.filter(message => message.includes('failed')).length)).toEqual([tries, tries])
    expect(writesFrom(from)).toEqual([])
  })

  test('once somebody sent away has their typing taken out, and nothing is left unsaved, no window is told anyone typed, so no saver waits for a save that never comes', async () => {
    const { a, b, api } = await both()
    api.refuse['session=a'] = { writes: 403 }
    type(a, '<p>Typed by A</p>')
    await until(() => a.refused && texts.toHtml(b.document) === stored('<p>Start</p>'))

    await until(() => b.records?.typed.length === 0, 2000)
  })

  test('typing of somebody sent away is taken out of the text, so the next save, as another, never carries it', async () => {
    const { a, b, api } = await both()
    api.refuse['session=a'] = { writes: 403 }
    type(a, '<p>Typed by A</p>')
    await until(() => a.refused && texts.toHtml(b.document) === stored('<p>Start</p>'))
    type(b, '<p>Start, and B</p>')

    await until(() => api.live.html === stored('<p>Start, and B</p>'))
    expect(texts.toHtml(b.document)).toBe(stored('<p>Start, and B</p>'))
  })

  test('somebody sent away while their save is succeeding keeps what it saved, and only what they typed after it is taken out', async () => {
    const realNow = Date.now.bind(Date)
    const later = { by: 0 }
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + later.by)
    const { a, b, api } = await both()
    let release = () => {}
    const held = new Promise<void>(resolve => release = resolve)
    const at = { gated: false, refusing: false }
    const answer = site.fake.fetchFor
    site.fake.fetchFor = cookie => async (request, options = {}) => {
      if (cookie === 'session=a' && request === LIVE && options.method === 'PATCH') {
        at.gated = true
        await held
      }
      if (cookie === 'session=a' && at.refusing && (options.method ?? 'GET') === 'GET') {
        throw httpError(403, undefined, { request })
      }
      return answer(cookie)(request, options)
    }
    type(a, '<p>Saved by A</p>')
    await until(() => at.gated)
    type(a, '<p>Saved by A, then more</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Saved by A, then more</p>'))
    later.by = RECHECK_MS + 1000
    at.refusing = true
    a.sendStateless('{}')
    await new Promise(resolve => setTimeout(resolve, 300))

    release()

    await until(() => api.live.html === stored('<p>Saved by A</p>'))
    await until(() => texts.toHtml(b.document) === stored('<p>Saved by A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    expect([texts.toHtml(b.document), api.live.html]).toEqual([stored('<p>Saved by A</p>'), stored('<p>Saved by A</p>')])
  })

  test('typing of somebody refused after their save stored the text\'s state, but before its HTML, does not come back once the text unloads and opens again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const world = await start()
    const answer = site.fake.fetchFor
    site.fake.fetchFor = cookie => async (request, options = {}) => {
      if (cookie === 'session=a' && request === LIVE && options.method === 'PATCH') {
        throw httpError(403, undefined, { request, method: 'PATCH' })
      }
      return answer(cookie)(request, options)
    }
    const a = world.open('session=a')
    await world.synced(a)
    type(a, '<p>Typed by A</p>')
    await until(() => a.refused)
    await until(() => !world.hocuspocus.documents.size, 8000)

    const b = world.open('session=b')
    await world.synced(b)

    expect(texts.toHtml(b.document)).toBe(stored('<p>Start</p>'))
  })

  test('leaving with typing unsaved saves it at once, as the one who leaves, never as who stays', async () => {
    const { a, b, api, writesFrom, from, close } = await both()
    stopped()
    type(a, '<p>Typed by A</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Typed by A</p>'))
    const before = [api.live.html, writesFrom(from)]
    await close(a)

    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    expect([before, new Set(writesFrom(from))]).toEqual([['<p>Start</p>', []], new Set(['session=a'])])
  })

  test('once a window closes, nothing the server keeps holds its cookie, nor is any key the cookie itself', async () => {
    site.settings = { collaborationLog: true }
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { a, b, api, hocuspocus, contexts, close } = await both()
    type(a, '<p>Typed by A</p>')
    await close(a)
    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    expect(reaches(hocuspocus, 'session=a')).toBe(false)
    await until(() => texts.toHtml(b.document) === stored('<p>Typed by A</p>'))
    type(b, '<p>Typed by B</p>')
    await until(() => api.live.html === stored('<p>Typed by B</p>'))
    await close(b)

    await until(() => !hocuspocus.documents.size)
    expect([reaches(hocuspocus, 'session='), contexts.map(({ cookie }) => cookie ?? ''), contexts.filter(({ key }) => key.includes('session')), info.mock.calls.map(([line]) => String(line)).filter(line => line.includes(' unloaded ')).map(line => line.replace(/.* held=/, ''))]).toEqual([false, ['', ''], [], ['0']])
  })

  test('typing nobody is left to save as is named in a warning, never with a cookie, and holds no cookie while the text stays', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api, hocuspocus, close } = await both()
    type(a, '<p>Typed by A</p>')
    api.down = true
    await close(a)
    await until(() => warn.mock.calls.some(([line]) => String(line).includes(LIVE)), 4000)
    api.down = false

    expect([reaches(hocuspocus, 'session=a'), warn.mock.calls.some(call => call.join(' ').includes('session')), texts.toHtml(b.document), api.live.html]).toEqual([false, false, stored('<p>Typed by A</p>'), '<p>Start</p>'])
  })

  test('typing the last to leave could not be saved stays held ten minutes, with no cookie, until a warning names it as lost when the text unloads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { open, synced, api, hocuspocus, close } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Typed by A</p>')
    api.down = true
    clock()
    await close(a)
    const named = () => warn.mock.calls.map(call => call.join(' ')).filter(line => line.includes(LIVE))
    await vi.advanceTimersByTimeAsync(10 * MINUTES - 2000)
    const held = [hocuspocus.documents.size, reaches(hocuspocus, 'session=a'), named()]
    await vi.advanceTimersByTimeAsync(4000)
    await until(() => !hocuspocus.documents.size, 1000)

    expect([held, named()]).toEqual([[1, false, []], [expect.stringContaining('lost')]])
    expect(named()).toEqual([expect.not.stringContaining('session')])
  })

  test('a text held for the typist who left is let go at once as the server stops, and named as not saved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { collaboration, open, synced, api, hocuspocus, close } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Typed by A</p>')
    api.down = true
    clock()
    await close(a)
    await vi.advanceTimersByTimeAsync(MINUTES)
    const asked = performance.now()
    await collaboration.stop()

    expect([performance.now() - asked < 2000, hocuspocus.documents.size, warn.mock.calls.map(call => call.join(' ')).filter(line => line.includes(LIVE))]).toEqual([true, 0, [expect.stringContaining('stopped before saving')]])
  })

  test('typing the last to leave could not be saved is saved as them when they come back from a new window within ten minutes, and as nobody else who comes meanwhile', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { open, synced, api, hocuspocus, close, writesFrom } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Typed by A</p>')
    api.down = true
    clock()
    await close(a)
    await vi.advanceTimersByTimeAsync(9 * MINUTES)
    api.down = false
    const from = api.requests.length
    await synced(open('session=b'))
    await new Promise(resolve => setTimeout(resolve, 600))
    await synced(open('session=a'))

    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    expect([new Set(writesFrom(from)), hocuspocus.documents.size]).toEqual([new Set(['session=a']), 1])
  })

  test('typing that could not be saved as its typist left is saved as them when they come back, and as nobody else meanwhile', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, api, open, synced, writesFrom, from, close } = await both()
    type(a, '<p>Typed by A</p>')
    api.down = true
    await close(a)
    await new Promise(resolve => setTimeout(resolve, 1500))
    api.down = false
    await synced(open('session=a'))

    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    expect(new Set(writesFrom(from))).toEqual(new Set(['session=a']))
  })
})

describe('a change from outside that replaced typing', { timeout: 15_000 }, () => {
  test('every window hears it must wait before a change from outside reaches it, and is free again only once it has', async () => {
    const { a, b, api } = await both()
    const before = texts.toHtml(a.document)
    const heard: Record<string, string[]> = { a: [], b: [] }
    for (const [name, window] of [['a', a], ['b', b]] as const) {
      window.on('stateless', ({ payload }: { payload: string }) => {
        const view = readRecords(payload)
        view && heard[name]!.push(`${view.waits ? 'waits' : 'free'} ${texts.toHtml(window.document)}`)
      })
    }
    api.live = { html: stored('<p>Restored</p>'), version: api.live.version + 1 }

    a.sendStateless('refresh')
    await until(() => [a, b].every(window => texts.toHtml(window.document) === stored('<p>Restored</p>') && window.records?.waits === false))

    const steps = (name: string) => [...new Set(heard[name])]
    expect([steps('a'), steps('b')]).toEqual([[`waits ${before}`, `free ${stored('<p>Restored</p>')}`], [`waits ${before}`, `free ${stored('<p>Restored</p>')}`]])
  })

  async function restored() {
    const world = await both()
    world.a.awareness!.setLocalStateField('user', { name: 'A' })
    world.b.awareness!.setLocalStateField('user', { name: 'B' })
    type(world.b, '<p>Typed by B</p>')
    await until(() => world.api.live.html === stored('<p>Typed by B</p>'))
    type(world.b, '<p>Typed by B, unsaved</p>')
    await until(() => texts.toHtml(world.a.document) === stored('<p>Typed by B, unsaved</p>'))
    world.api.live = { html: stored('<p>Restored</p>'), version: world.api.live.version + 1 }
    world.a.sendStateless('refresh')
    const replaced = () => world.a.records?.question
    await until(() => !!replaced())
    return { ...world, replaced }
  }

  test('typing a window that was not asked sends while another is asked is taken out, and neither kept nor saved, and the text kept is the asked window\'s', async () => {
    const { a, b, api, replaced, writesFrom } = await restored()
    const from = api.requests.length
    type(a, '<p>Restored, and A</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Restored</p>') && texts.toHtml(a.document) === stored('<p>Restored</p>'))

    b.sendStateless(JSON.stringify({ keep: replaced()!.id }))
    await until(() => api.live.html === stored('<p>Typed by B, unsaved</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))

    expect([texts.toHtml(a.document), new Set(writesFrom(from))]).toEqual([stored('<p>Typed by B, unsaved</p>'), new Set(['session=b'])])
  })

  test('only the window whose typing was taken out hears that it was', async () => {
    const { a, b } = await restored()
    type(a, '<p>Restored, and A</p>')
    await until(() => a.heard.includes('{"takenOut":true}') && texts.toHtml(a.document) === stored('<p>Restored</p>'))
    await new Promise(resolve => setTimeout(resolve, 300))

    expect([a.heard.filter(message => message === '{"takenOut":true}').length, b.heard.includes('{"takenOut":true}')]).toEqual([1, false])
  })

  test('the window asked hears their text, and no window hears the text from before', async () => {
    const { a, b } = await restored()
    await until(() => !!b.records?.question)
    const heard = JSON.stringify([a.heard, a.views, b.heard, b.views])

    expect([b.records?.question?.asked, a.records?.question?.asked, heard.includes('unsaved'), heard.includes('Restored')]).toEqual([[b.document.clientID], [b.document.clientID], false, true])
  })

  test('the asked window loading the new version closes the question for everyone, and the text is theirs to type in again', async () => {
    const { a, b, api, replaced } = await restored()

    b.sendStateless(JSON.stringify({ theirs: replaced()!.id, client: b.document.clientID }))
    await until(() => !replaced())
    type(a, '<p>Restored, and A</p>')

    await until(() => api.live.html === stored('<p>Restored, and A</p>'))
  })

  test('a window answering for another window is ignored, and the question stays open', async () => {
    const { a, b, replaced, serverRecords, handled } = await restored()
    const changes = changesOf(outsideOf(serverRecords()))
    const answer = JSON.stringify({ theirs: replaced()!.id, client: b.document.clientID })

    a.sendStateless(answer)
    await handled(answer)

    expect([changes, replaced()]).toEqual([[], expect.objectContaining({ asked: [b.document.clientID] })])
    expect(replaced()!.answered).toBeUndefined()
  })

  function alsoShows(window: { awareness: Awareness | null }, client: number) {
    const doc = new Y.Doc()
    doc.clientID = client
    const named = new Awareness(doc)
    while (named.meta.get(client)!.clock <= (window.awareness!.meta.get(client)?.clock ?? 0)) {
      named.setLocalState({ user: { name: 'Not me' } })
    }
    applyAwarenessUpdate(window.awareness!, encodeAwarenessUpdate(named, [client]), 'named')
  }

  test('a window is answered for only by its own person, and the question stays open', async () => {
    const { a, b, replaced, handled } = await restored()
    alsoShows(a, b.document.clientID)
    const answer = JSON.stringify({ theirs: replaced()!.id, client: b.document.clientID })

    a.sendStateless(answer)
    await handled(answer)

    expect([replaced()?.asked, replaced()?.answered]).toEqual([[b.document.clientID], undefined])
  })

  test('another person closing their window leaves the question open for the window asked', async () => {
    const { a, b, close } = await restored()
    alsoShows(a, b.document.clientID)
    await new Promise(resolve => setTimeout(resolve, 100))

    await close(a)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect([b.records?.question?.asked, b.records?.question?.answered]).toEqual([[b.document.clientID], undefined])
  })

  test('Keep mine from a window that was never asked changes nothing, and the question stays open for the window asked', async () => {
    const { a, b, api, replaced, handled } = await restored()
    const keep = JSON.stringify({ keep: replaced()!.id })

    a.sendStateless(keep)
    await handled(keep)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect([api.live.html, texts.toHtml(b.document), replaced()?.asked]).toEqual([stored('<p>Restored</p>'), stored('<p>Restored</p>'), [b.document.clientID]])
  })

  test('the asked window\'s awareness going out of date, as in a background tab, keeps the question open', async () => {
    const { b, hocuspocus, replaced } = await restored()

    removeAwarenessStates([...hocuspocus.documents.values()][0]!.awareness, [b.document.clientID], 'timeout')
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(replaced()).toEqual(expect.objectContaining({ asked: [b.document.clientID] }))
    expect(replaced()!.answered).toBeUndefined()
  })

  async function erasedByB() {
    const world = await both()
    world.b.awareness!.setLocalStateField('user', { name: 'B' })
    type(world.b, '<p>Typed by B</p>')
    await until(() => world.api.live.html === stored('<p>Typed by B</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const clock = () => Y.decodeStateVector(Y.encodeStateVector(world.b.document)).get(world.b.document.clientID)
    const before = clock()
    type(world.b, '<p>Typed</p>')
    await until(() => texts.toHtml(world.a.document) === stored('<p>Typed</p>'))
    expect(clock()).toBe(before)
    return world
  }

  test('a window that only erased is asked on a change from outside, and Keep mine puts its erasure back', async () => {
    const { a, b, api } = await erasedByB()
    api.live = { html: stored('<p>Restored</p>'), version: api.live.version + 1 }
    a.sendStateless('refresh')
    await until(() => !!b.records?.question)

    b.sendStateless(JSON.stringify({ keep: b.records!.question!.id }))
    await until(() => api.live.html === stored('<p>Typed</p>'))
  })

  test('a window that only erased is named among those who typed since the last save', async () => {
    const { a, b } = await erasedByB()

    await until(() => !!a.records?.typed.includes(b.document.clientID), 400)
  })

  test('a window whose erasing was taken out while the text waited is not asked by the next change from outside', async () => {
    const { a, b, api, replaced } = await restored()
    type(a, '<p>Rest</p>')
    await until(() => a.heard.includes('{"takenOut":true}') && texts.toHtml(a.document) === stored('<p>Restored</p>'))
    b.sendStateless(JSON.stringify({ keep: replaced()!.id }))
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B, unsaved</p>'))

    api.live = { html: stored('<p>Again</p>'), version: api.live.version + 1 }
    a.sendStateless('refresh')
    await until(() => texts.toHtml(a.document) === stored('<p>Again</p>'))
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(replaced()?.asked ?? []).not.toContain(a.document.clientID)
  })

  test('a window that only erased is saved as its typist', async () => {
    const { a, api, writesFrom } = await erasedByB()
    const from = api.requests.length
    a.sendStateless(JSON.stringify({ flush: 'f' }))

    await until(() => api.live.html === stored('<p>Typed</p>'))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(new Set(writesFrom(from))).toEqual(new Set(['session=b']))
  })

  test('the asked window closing without an answer closes the question at once, and the text is everyone\'s to type in again', async () => {
    const { a, b, api, replaced, close } = await restored()

    await close(b)
    await until(() => !replaced(), 1000)
    type(a, '<p>Restored, and A</p>')

    await until(() => api.live.html === stored('<p>Restored, and A</p>'))
  })
})

test('a Redis the server cannot set up still lets the collaboration be made, so it is never made broken for good', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  site.settings = { redisUrl: 'not a url' }
  const { collaboration } = await start()

  await expect(collaboration.linked).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Redis could not be set up'), expect.any(String))
})

describe('an API outage that drops every window at once', { timeout: 20_000 }, () => {
  const drop = (window: { configuration: { websocketProvider: { disconnect: () => void } } }) => window.configuration.websocketProvider.disconnect()
  const back = (window: { configuration: { websocketProvider: { connect: () => Promise<unknown> } } }) => window.configuration.websocketProvider.connect()

  test('windows that come back after the text unloaded are let in, and their typing that had crossed live is saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api, hocuspocus } = await both()
    type(a, '<p>Saved before</p>')
    await until(() => api.live.html === stored('<p>Saved before</p>'))
    type(b, '<p>Saved before, and crossed live</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Saved before, and crossed live</p>'))
    api.down = true
    type(a, '<p>Saved before, and crossed live, and A</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Saved before, and crossed live, and A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    clock()
    drop(a)
    drop(b)
    type(b, '<p>Saved before, and crossed live, and A, and B offline</p>')
    await left(hocuspocus)
    await vi.advanceTimersByTimeAsync(11 * MINUTES)
    await until(() => !hocuspocus.documents.size, 2000)
    api.down = false
    await Promise.all([back(a), back(b)])

    await until(() => api.live.html === stored('<p>Saved before, and crossed live, and A, and B offline</p>'), 6000).catch(() => {})
    expect([a.refused, b.refused, errors.mock.calls.map(call => String(call[0])).filter(line => line.includes('beforeSync')), api.live.html]).toEqual([false, false, [], stored('<p>Saved before, and crossed live, and A, and B offline</p>')])
  })
})

describe('a window that comes back to a text that unloaded', { timeout: 20_000 }, () => {
  test('a keystroke sent before the window\'s own sync lands is never refused, and is saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api, hocuspocus, close } = await both()
    await close(b)
    type(a, '<p>Saved</p>')
    await until(() => api.live.html === stored('<p>Saved</p>'))
    api.down = true
    clock()
    a.configuration.websocketProvider.disconnect()
    type(a, '<p>Saved, offline</p>')
    await left(hocuspocus)
    await vi.advanceTimersByTimeAsync(11 * MINUTES)
    await until(() => !hocuspocus.documents.size, 2000)
    api.down = false
    const answer = site.fake.fetchFor
    site.fake.fetchFor = cookie => async (...asked) => {
      await new Promise(resolve => setTimeout(resolve, 150))
      return answer(cookie)(...asked)
    }
    a.configuration.websocketProvider.connect()
    await until(() => a.configuration.websocketProvider.status === 'connected', 3000)
    await new Promise(resolve => setTimeout(resolve, 50))
    type(a, '<p>Saved, offline, as it came back</p>')

    await until(() => api.live.html === stored('<p>Saved, offline, as it came back</p>'), 4000).catch(() => {})
    expect([a.refused, errors.mock.calls.map(call => String(call[0])).filter(line => line.includes('beforeSync') || line.includes('Forbidden')), api.live.html]).toEqual([false, [], stored('<p>Saved, offline, as it came back</p>')])
  })

  test('a window whose save the API failed gets back in once the text unloaded, and its typing is saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api, hocuspocus, close } = await both()
    await close(b)
    api.refuse['session=a'] = { writes: 503 }
    type(a, '<p>Typed</p>')
    await until(() => a.heard.some(message => message.includes('"failed"')), 4000)
    clock()
    a.configuration.websocketProvider.disconnect()
    await left(hocuspocus)
    await vi.advanceTimersByTimeAsync(11 * MINUTES)
    await until(() => !hocuspocus.documents.size, 2000)
    delete api.refuse['session=a']
    a.configuration.websocketProvider.connect()

    await until(() => api.live.html === stored('<p>Typed</p>'), 4000).catch(() => {})
    expect([a.refused, errors.mock.calls.map(call => String(call[0])).filter(line => line.includes('beforeSync')), api.live.html]).toEqual([false, [], stored('<p>Typed</p>')])
  })
})

describe('a live text whose first save makes a draft', { timeout: 15_000 }, () => {
  const moved = (window: { heard: string[] }) => window.heard.some(message => message.includes('"moved"'))

  test('sends its window on to the draft, and every word typed before, during and after that save is in the draft once', async () => {
    const { follow, synced, api } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start one</p>')
    await until(() => a.windows[0]!.heard.some(message => message.includes('"saving":true')))
    type(a.now, '<p>Start one two</p>')
    await until(() => a.windows.length === 2 && a.now.synced)
    type(a.now, '<p>Start one two three</p>')
    await until(() => api.draft?.html === stored('<p>Start one two three</p>'))

    expect([api.draft?.iri, api.live.html, texts.toHtml(a.document), a.windows[0]!.closed]).toEqual([DRAFT, '<p>Start</p>', stored('<p>Start one two three</p>'), MOVED_REASON])
  })

  test('sends both windows on to the draft, and each one\'s typing before, during and after that save is in the draft once, and in both', async () => {
    const { follow, synced, api } = await start({ drafts: true })
    const [a, b] = [follow('session=a'), follow('session=b')]
    await synced(a.now)
    await synced(b.now)
    type(a.now, '<p>Start a1</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Start a1</p>'))
    await until(() => b.windows[0]!.heard.some(message => message.includes('"saving":true')))
    type(b.now, '<p>Start a1 b1</p>')
    await until(() => a.windows.length === 2 && b.windows.length === 2 && a.now.synced && b.now.synced && texts.toHtml(a.document) === stored('<p>Start a1 b1</p>'))
    type(a.now, '<p>Start a1 b1 a2</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Start a1 b1 a2</p>'))
    type(b.now, '<p>Start a1 b1 a2 b2</p>')
    await until(() => api.draft?.html === stored('<p>Start a1 b1 a2 b2</p>'))

    expect([texts.toHtml(a.document), texts.toHtml(b.document), api.live.html]).toEqual([stored('<p>Start a1 b1 a2 b2</p>'), stored('<p>Start a1 b1 a2 b2</p>'), '<p>Start</p>'])
  })

  test('answers a flush that made the draft with the draft, then closes the window as moved', async () => {
    const { follow, synced } = await start({ drafts: true })
    const a = follow('session=a')
    const first = a.now
    await synced(first)
    type(first, '<p>Start one</p>')
    first.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => first.closed !== undefined)
    const answer = first.heard.map(message => JSON.parse(message) as { flushed?: string, saved?: { '@id': string } }).find(({ flushed }) => flushed === 'f')

    expect([answer?.saved?.['@id'], moved(first), first.closed]).toEqual([DRAFT, true, MOVED_REASON])
  })

  test('a draft published elsewhere ends its text: the window that typed since its last save hears its text, and the text is closed as ended', async () => {
    const { follow, synced, api } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start one</p>')
    await until(() => api.draft?.html === stored('<p>Start one</p>') && a.windows.length === 2 && a.now.synced)
    a.now.awareness!.setLocalStateField('user', { name: 'A' })
    await new Promise(resolve => setTimeout(resolve, 100))
    api.publish()
    type(a.now, '<p>Start one unsaved</p>')
    a.now.sendStateless('refresh')
    await until(() => a.now.closed !== undefined)

    expect([a.now.heard.map(message => JSON.parse(message)).find(({ ended }) => ended), a.now.closed, api.live.html]).toEqual([{ ended: true, mine: stored('<p>Start one unsaved</p>') }, ENDED_REASON, stored('<p>Start one</p>')])
  })

  test('a live text that moved is let go as soon as its last window is closed, so a window joining later loads it afresh', async () => {
    const { follow, open, synced, api, close, hocuspocus } = await start({ drafts: true })
    const a = follow('session=a')
    const stays = open('session=c')
    await synced(a.now)
    await synced(stays)
    type(a.now, '<p>Start one</p>')
    await until(() => api.draft?.html === stored('<p>Start one</p>') && a.windows.length === 2 && a.now.synced && stays.closed !== undefined)
    const held = hocuspocus.documents.has(TEXT)
    await close(a.now)

    expect(held).toBe(false)
  })

  test('a window that joins the live text after it moved hears where it moved and is closed as moved', async () => {
    const { follow, open, synced, api, close } = await start({ drafts: true })
    const a = follow('session=a')
    const stays = open('session=c')
    await synced(a.now)
    await synced(stays)
    type(a.now, '<p>Start one</p>')
    await until(() => api.draft?.html === stored('<p>Start one</p>') && a.windows.length === 2 && a.now.synced && stays.closed !== undefined)
    const late = open('session=b')
    await until(() => late.closed !== undefined)
    await close(a.now)

    expect([late.heard.some(message => message.includes(`"moved":"${DRAFT}"`)), late.closed]).toEqual([true, MOVED_REASON])
  })

  test('a draft published elsewhere sends a window\'s text back only to the connection it typed on', async () => {
    const { follow, open, synced, api } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start one</p>')
    await until(() => api.draft?.html === stored('<p>Start one</p>') && a.windows.length === 2 && a.now.synced)
    a.now.awareness!.setLocalStateField('user', { name: 'A' })
    const same = new Y.Doc()
    same.clientID = a.now.document.clientID
    const other = open('session=b', same, textOf(DRAFT))
    await synced(other)
    other.awareness!.setLocalStateField('user', { name: 'B' })
    await new Promise(resolve => setTimeout(resolve, 100))
    type(a.now, '<p>Start one unsaved</p>')
    await new Promise(resolve => setTimeout(resolve, 100))
    api.publish()
    a.now.sendStateless('refresh')
    await until(() => a.now.closed !== undefined && other.closed !== undefined)
    const endedFor = (window: { heard: string[] }) => window.heard.map(message => JSON.parse(message)).find(({ ended }) => ended)

    expect([endedFor(a.now), endedFor(other)]).toEqual([{ ended: true, mine: stored('<p>Start one unsaved</p>') }, { ended: true }])
  })

  test('a window\'s text goes back to the first connection it typed on, not to another that passes on that window\'s typing', async () => {
    const { follow, open, synced, api } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start one</p>')
    await until(() => api.draft?.html === stored('<p>Start one</p>') && a.windows.length === 2 && a.now.synced)
    type(a.now, '<p>Start one two</p>')
    await until(() => api.draft?.html === stored('<p>Start one two</p>'))
    a.now.awareness!.setLocalStateField('user', { name: 'A' })
    const other = open('session=b', new Y.Doc(), textOf(DRAFT))
    await synced(other)
    other.awareness!.setLocalStateField('user', { name: 'B' })
    await new Promise(resolve => setTimeout(resolve, 100))
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(a.now.document))
    copy.clientID = a.now.document.clientID
    const before = Y.encodeStateVector(copy)
    texts.replace(copy, '<p>Start one two unsaved</p>')
    Y.applyUpdate(other.document, Y.encodeStateAsUpdate(copy, before))
    await until(() => texts.toHtml(a.now.document) === stored('<p>Start one two unsaved</p>'))
    api.publish()
    a.now.sendStateless('refresh')
    await until(() => a.now.closed !== undefined && other.closed !== undefined)
    const endedFor = (window: { heard: string[] }) => window.heard.map(message => JSON.parse(message)).find(({ ended }) => ended)

    expect([endedFor(a.now), endedFor(other)]).toEqual([{ ended: true, mine: stored('<p>Start one two unsaved</p>') }, { ended: true }])
  })

  test('once the connection a window typed on is closed, the connection it opens next takes its text', async () => {
    const { follow, open, synced, api, close } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start one</p>')
    await until(() => api.draft?.html === stored('<p>Start one</p>') && a.windows.length === 2 && a.now.synced)
    type(a.now, '<p>Start one two</p>')
    await until(() => api.draft?.html === stored('<p>Start one two</p>'))
    const keep = open('session=c', new Y.Doc(), textOf(DRAFT))
    await synced(keep)
    const document = a.now.document
    const seen = a.now.awareness!.meta.get(document.clientID)?.clock ?? 0
    await close(a.now)
    const again = open('session=a', document, textOf(DRAFT))
    await synced(again)
    for (let clock = 0; clock <= seen + 1; clock++) {
      again.awareness!.setLocalStateField('user', { name: 'A' })
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    type(again, '<p>Start one two unsaved again</p>')
    await until(() => texts.toHtml(keep.document) === stored('<p>Start one two unsaved again</p>'))
    api.publish()
    again.sendStateless('refresh')
    await until(() => again.closed !== undefined)
    const endedFor = (window: { heard: string[] }) => window.heard.map(message => JSON.parse(message)).find(({ ended }) => ended)

    expect(endedFor(again)).toEqual({ ended: true, mine: stored('<p>Start one two unsaved again</p>') })
  })

  test('a permanently deleted draft never brings its words back to the live text opened again', async () => {
    const { follow, open, synced, api, close } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start gone</p>')
    await until(() => api.draft?.html === stored('<p>Start gone</p>') && a.windows.length === 2 && a.now.synced)
    api.discard()
    await close(a.now)
    const again = open('session=a')
    await synced(again)

    expect([texts.toHtml(again.document), api.state?.state.includes('gone')]).toEqual([stored('<p>Start</p>'), false])
  })
})

test('a refresh asked for by somebody signed out sends them away without a rejection nobody handles', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const unhandled: unknown[] = []
  const heard = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', heard)
  const { a, api } = await both()
  api.refuse['session=a'] = { all: 401 }
  a.sendStateless('refresh')
  await until(() => a.refused, 3000).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 300))
  process.off('unhandledRejection', heard)

  expect([a.refused, unhandled.map(reason => String(reason))]).toEqual([true, []])
})

describe('a text held while a window\'s Publish, Delete or Add runs', { timeout: 15_000 }, () => {
  const hold = (window: { sendStateless: (payload: string) => void }, reason: string | false) => window.sendStateless(JSON.stringify({ hold: reason }))

  test('every window reads the text as held, with the reason', async () => {
    const { a, b } = await both()
    hold(a, 'publishing')

    await until(() => heldFor(b.records) === 'publishing')
    expect([heldFor(a.records), heldFor(b.records)]).toEqual(['publishing', 'publishing'])
  })

  test('typing sent while the text is held stays in it, in every window', async () => {
    const { a, b } = await both()
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    type(b, '<p>Typed by B while held</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B while held</p>'))

    await new Promise(resolve => setTimeout(resolve, 900))
    expect([texts.toHtml(a.document), texts.toHtml(b.document)]).toEqual([stored('<p>Typed by B while held</p>'), stored('<p>Typed by B while held</p>')])
  })

  test('the holding window\'s flush saves typing that reached the text while it was held, as whoever typed it', async () => {
    const { a, b, api, writesFrom, from } = await both()
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    type(b, '<p>Typed by B while held</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B while held</p>'))
    a.sendStateless(JSON.stringify({ flush: 'f' }))

    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    expect([api.live.html, [...new Set(writesFrom(from))]]).toEqual([stored('<p>Typed by B while held</p>'), ['session=b']])
  })

  test('typing after the flush of a held text is saved only once the hold is released, as whoever typed it', async () => {
    const { a, b, api, writesFrom, from } = await both()
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    type(b, '<p>Typed by B after the flush</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B after the flush</p>'))
    await new Promise(resolve => setTimeout(resolve, 2500))
    const whileHeld = [api.live.html, writesFrom(from)]

    hold(a, false)

    await until(() => api.live.html === stored('<p>Typed by B after the flush</p>'))
    expect([whileHeld, [...new Set(writesFrom(from))]]).toEqual([['<p>Start</p>', []], ['session=b']])
  })

  test('a typist leaving while a flushed hold is on is saved at once, as them', async () => {
    const { a, b, api, writesFrom, from, close } = await both()
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    type(b, '<p>Typed by B after the flush</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B after the flush</p>'))
    await close(b)

    await until(() => api.live.html === stored('<p>Typed by B after the flush</p>'), 1000)
    expect([...new Set(writesFrom(from))]).toEqual(['session=b'])
  })

  test.each([[false], [true]])('typing not yet saved is saved at once, as whoever typed it, when a linked server holds the text, even when it has flushed already (%s)', async (flushed) => {
    const { b, api, writesFrom, from, hocuspocus, collaboration } = await both()
    const doc = [...hocuspocus.documents.values()][0]!
    const there = silentServer(collaboration.states(doc)!)
    const typing = setInterval(() => type(b, `<p>Typed by B ${Date.now()}</p>`), 100)
    await new Promise(resolve => setTimeout(resolve, 300))
    const before = api.live.html
    there.set({ holds: { there: { reason: 'publishing', until: Date.now() + 30_000, ...(flushed ? { flushed: true as const } : {}) } } })
    await new Promise(resolve => setTimeout(resolve, 300))
    clearInterval(typing)

    expect([before, api.live.html.startsWith('<p>Typed by B'), [...new Set(writesFrom(from))]]).toEqual(['<p>Start</p>', true, ['session=b']])
  })

  test('typing held back by a hold flushed on a linked server is saved, as whoever typed it, once that server releases it', async () => {
    const { b, api, writesFrom, from, hocuspocus, collaboration } = await both()
    const doc = [...hocuspocus.documents.values()][0]!
    const there = silentServer(collaboration.states(doc)!)
    there.set({ holds: { there: { reason: 'publishing', until: Date.now() + 30_000, flushed: true } } })
    type(b, '<p>Typed by B while held there</p>')
    await until(() => texts.toHtml(doc) === stored('<p>Typed by B while held there</p>'))
    await new Promise(resolve => setTimeout(resolve, 2500))
    const whileHeld = api.live.html

    there.set({ holds: {} })

    await until(() => api.live.html === stored('<p>Typed by B while held there</p>'))
    expect([whileHeld, [...new Set(writesFrom(from))]]).toEqual(['<p>Start</p>', ['session=b']])
  })

  test('typing after a held Publish is released is asked about by a change from outside, as any other typing', async () => {
    const { a, b, api } = await both()
    b.awareness!.setLocalStateField('user', { name: 'B' })
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    type(b, '<p>Typed by B while held</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B while held</p>'))
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    hold(a, false)
    await until(() => heldFor(b.records) === undefined)
    type(b, '<p>Typed by B after</p>')
    await until(() => api.live.html === stored('<p>Typed by B after</p>'))
    type(b, '<p>Typed by B after, unsaved</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B after, unsaved</p>'))
    api.live = { html: stored('<p>Restored</p>'), version: api.live.version + 1 }
    a.sendStateless('refresh')

    await until(() => !!b.records?.question)
    expect(b.records?.question?.asked).toEqual([b.document.clientID])
  })

  test('typing after the flush of a held text is saved once the hold ends after 30 seconds', async () => {
    const { a, b, api, writesFrom, from } = await both()
    clock()
    hold(a, 'adding')
    await until(() => heldFor(b.records) === 'adding')
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    type(b, '<p>Typed by B after the flush</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B after the flush</p>'))
    await vi.advanceTimersByTimeAsync(29_000)
    const whileHeld = api.live.html

    await vi.advanceTimersByTimeAsync(1000)

    await until(() => api.live.html === stored('<p>Typed by B after the flush</p>'))
    expect([whileHeld, [...new Set(writesFrom(from))]]).toEqual(['<p>Start</p>', ['session=b']])
  })

  test('a flush while the text is held saves what was typed before it', async () => {
    const { a, b, api } = await both()
    stopped()
    type(a, '<p>Typed by A</p>')
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing' && texts.toHtml(b.document) === stored('<p>Typed by A</p>'))
    const before = api.live.html
    a.sendStateless(JSON.stringify({ flush: 'f' }))

    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    const reply = JSON.parse(a.heard.find(message => message.includes('"flushed":"f"'))!)
    expect([before, reply.saved?.html, api.live.html]).toEqual(['<p>Start</p>', stored('<p>Typed by A</p>'), stored('<p>Typed by A</p>')])
  })

  test('the window that held the text releases it, and typing is saved again', async () => {
    const { a, b, api } = await both()
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    hold(a, false)
    await until(() => heldFor(b.records) === undefined)
    type(b, '<p>Typed by B</p>')

    await until(() => api.live.html === stored('<p>Typed by B</p>'))
  })

  test('the text is released once the window that held it closes', async () => {
    const { a, b, close } = await both()
    hold(a, 'deleting')
    await until(() => heldFor(b.records) === 'deleting')
    await close(a)

    await until(() => heldFor(b.records) === undefined)
  })

  test('the text is released at once when the window that held it lets its text go but keeps the tab\'s socket open', async () => {
    const { a, b } = await both()
    hold(a, 'deleting')
    await until(() => heldFor(b.records) === 'deleting')
    a.destroy()

    await until(() => heldFor(b.records) === undefined, 1000)
  })

  test('a text opened again after it unloaded is never held by a hold saved in its state while the text was flushed', async () => {
    const { open, synced, close, hocuspocus, api } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Typed by A</p>')
    hold(a, 'deleting')
    await until(() => heldFor(a.records) === 'deleting')
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    const saved = api.state!.state
    await close(a)
    await until(() => !hocuspocus.documents.size)
    const again = open('session=b')
    await synced(again)

    await until(() => !!again.records)
    expect([saved === api.state!.state, heldFor(again.records), again.records?.held]).toEqual([true, undefined, undefined])
  })

  test('the text is released 30 seconds after it was held when its window never says or closes', async () => {
    const { a, b, hocuspocus, collaboration } = await both()
    clock()
    const sent = Date.now()
    hold(a, 'adding')
    await until(() => heldFor(b.records) === 'adding')
    const seen = Date.now()
    const heldUntil = b.records!.held!.until
    const doc = [...hocuspocus.documents.values()][0]!
    const onServer = () => heldFor(viewOf(collaboration.records(doc)!, collaboration.states(doc)!))
    await vi.advanceTimersByTimeAsync(heldUntil - Date.now() - 1)
    const before = onServer()
    await vi.advanceTimersByTimeAsync(1)
    const after = onServer()

    await until(() => heldFor(b.records) === undefined)
    expect([before, after, heldUntil >= sent + 30_000 && heldUntil <= seen + 30_000]).toEqual(['adding', undefined, true])
  })

  test('a second hold takes the newer reason, and the text is released only once every hold is', async () => {
    const { a, b } = await both()
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    hold(b, 'deleting')
    await until(() => heldFor(a.records) === 'deleting')
    hold(b, false)
    await until(() => heldFor(a.records) === 'publishing')
    const stillHeld = heldFor(b.records)
    hold(a, false)

    await until(() => heldFor(b.records) === undefined)
    expect(stillHeld).toBe('publishing')
  })

  test('a hold from a window whose person is signed out is ignored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { a, b, api, serverStates, handled } = await both()
    const changes = holdChangesOf(serverStates())
    api.refuse['session=a'] = { all: 401 }
    hold(a, 'publishing')
    await until(() => a.refused, 3000)
    await handled(JSON.stringify({ hold: 'publishing' }))

    expect([changes, heldFor(b.records)]).toEqual([[], undefined])
  })

  test.each([
    ['released', (world: Awaited<ReturnType<typeof both>>) => hold(world.a, false)],
    ['closed', (world: Awaited<ReturnType<typeof both>>) => world.close(world.a)],
  ])('a hold its window %s while its access was still being checked is never taken', async (_, end) => {
    const world = await both()
    const answer = site.fake.fetchFor
    site.fake.fetchFor = cookie => async (...asked) => {
      await new Promise(resolve => setTimeout(resolve, 200))
      return answer(cookie)(...asked)
    }
    const changes = holdChangesOf(world.serverStates())
    hold(world.a, 'publishing')
    await end(world)
    await world.handled(JSON.stringify({ hold: 'publishing' }))

    expect([changes, heldFor(world.b.records)]).toEqual([[], undefined])
  })

  test('a hold with no known reason is ignored', async () => {
    const { a, b, serverStates, handled } = await both()
    const changes = holdChangesOf(serverStates())
    hold(a, 'anything')
    await handled(JSON.stringify({ hold: 'anything' }))

    expect([changes, heldFor(b.records)]).toEqual([[], undefined])
  })
})

describe('a window asking for its text to be saved now', { timeout: 15_000 }, () => {
  async function answerTo(window: { sendStateless: (payload: string) => void, heard: string[] }, id: string) {
    window.sendStateless(JSON.stringify({ flush: id }))
    await until(() => window.heard.some(message => message.includes(`"flushed":"${id}"`)))
    return JSON.parse(window.heard.find(message => message.includes(`"flushed":"${id}"`))!)
  }

  test('is answered, to that window only, once a save that includes what was typed after a save in flight is stored', async () => {
    const { a, b, api } = await both()
    const answer = site.fake.fetchFor
    site.fake.fetchFor = cookie => async (...asked) => {
      await new Promise(resolve => setTimeout(resolve, 200))
      return answer(cookie)(...asked)
    }
    type(a, '<p>One</p>')
    await until(() => a.heard.some(message => message.includes('"saving":true')))
    type(a, '<p>One, two</p>')

    const flushed = await answerTo(a, 'f1')
    expect([flushed.saved?.html, api.live.html, b.heard.some(message => message.includes('flushed'))]).toEqual([stored('<p>One, two</p>'), stored('<p>One, two</p>'), false])
  })

  test('while another server saves the text, waits for that save and answers with the version it stored', async () => {
    const { open, synced, api, hocuspocus, collaboration } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.live.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const doc = [...hocuspocus.documents.values()][0]!
    const records = collaboration.records(doc)!
    const linked = { source: 'redis' }
    const elsewhere = silentServer(collaboration.states(doc)!)
    elsewhere.set({ saving: true })
    const asked = Date.now()
    const answered = answerTo(a, 'f-elsewhere')
    await new Promise(resolve => setTimeout(resolve, 400))
    api.live = { ...api.live, html: stored('<p>Start A, B</p>'), version: 3 }
    doc.transact(() => texts.replace(doc, '<p>Start A, B</p>'), linked)
    setLedger(records, { ...ledgerOf(records), at: { iri: LIVE, version: 3, html: stored('<p>Start A, B</p>') } }, linked)
    elsewhere.set({ saving: false })
    const flushed = await answered

    expect([flushed.saved?._metadata?.version, flushed.saved?.html, Date.now() - asked >= 400]).toEqual([3, stored('<p>Start A, B</p>'), true])
  })

  test('while another server has typing it has not saved, waits for it to be saved and answers with the version stored', async () => {
    const { open, synced, api, hocuspocus, collaboration } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.live.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const doc = [...hocuspocus.documents.values()][0]!
    const records = collaboration.records(doc)!
    const linked = { source: 'redis' }
    const elsewhere = silentServer(collaboration.states(doc)!)
    elsewhere.set({ typed: [42] })
    const asked = Date.now()
    const answered = answerTo(a, 'f-typed-elsewhere')
    await new Promise(resolve => setTimeout(resolve, 400))
    api.live = { ...api.live, html: stored('<p>Start A, B</p>'), version: 3 }
    doc.transact(() => texts.replace(doc, '<p>Start A, B</p>'), linked)
    setLedger(records, { ...ledgerOf(records), at: { iri: LIVE, version: 3, html: stored('<p>Start A, B</p>') } }, linked)
    elsewhere.set({ typed: [] })
    const flushed = await answered

    expect([flushed.saved?._metadata?.version, flushed.saved?.html, Date.now() - asked >= 400]).toEqual([3, stored('<p>Start A, B</p>'), true])
  })

  test('while another server\'s save of its typing fails, as with the API down, answers once that save has stopped, without waiting for that typing to be saved', async () => {
    const { open, synced, api, hocuspocus, collaboration } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.live.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const doc = [...hocuspocus.documents.values()][0]!
    const elsewhere = silentServer(collaboration.states(doc)!)
    elsewhere.set({ typed: [42] })
    const asked = Date.now()
    const answered = answerTo(a, 'f-failed-elsewhere')
    await new Promise(resolve => setTimeout(resolve, 200))
    elsewhere.set({ typed: [42], saving: true })
    await new Promise(resolve => setTimeout(resolve, 200))
    elsewhere.set({ typed: [42], saving: false })
    const flushed = await answered

    expect([flushed.saved?.html, Date.now() - asked < 2000]).toEqual([stored('<p>Start A</p>'), true])
  })

  test('waits for typing another server has not saved when what that server is doing reaches this one only in the answer to its catch-up', async () => {
    const there: { server?: ReturnType<typeof silentServer> } = {}
    site.link = { catchUp: async () => [], records: { link: () => () => {}, catchUp: async () => {
      await new Promise(resolve => setTimeout(resolve, 200))
      there.server?.set({ typed: [42] })
    } } }
    const { open, synced, api, hocuspocus, collaboration } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.live.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const doc = [...hocuspocus.documents.values()][0]!
    const elsewhere = there.server = silentServer(collaboration.states(doc)!)
    let answeredAt = 0
    const answered = answerTo(a, 'f-late-elsewhere').then(() => answeredAt = Date.now())
    await new Promise(resolve => setTimeout(resolve, 1500))
    elsewhere.set({ typed: [42], saving: true })
    await new Promise(resolve => setTimeout(resolve, 200))
    const stoppedAt = Date.now()
    elsewhere.set({ typed: [], saving: false })
    await answered

    expect(answeredAt >= stoppedAt).toBe(true)
  })

  test('with no save in flight on any server, is answered at once', async () => {
    const { open, synced, api } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.live.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const asked = Date.now()
    const flushed = await answerTo(a, 'f-alone')

    expect([flushed.saved?._metadata?.version, Date.now() - asked < 300]).toEqual([api.live.version, true])
  })

  test('with nothing new to save, is answered with the stored item', async () => {
    const { a } = await both()

    expect(await answerTo(a, 'f2')).toEqual({ flushed: 'f2', saved: expect.objectContaining({ '@id': LIVE, 'html': '<p>Start</p>' }) })
  })

  test('is answered failed with the API\'s status when the save fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, api } = await both()
    api.refuse['session=a'] = { writes: 500 }
    type(a, '<p>Typed by A</p>')

    expect(await answerTo(a, 'f3')).toEqual({ flushed: 'f3', failed: 500 })
  })

  test('is answered failed, after every window heard it failed, when access cannot be checked as the API is down', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api } = await both()
    api.down = true
    type(a, '<p>Typed by A</p>')

    expect(await answerTo(a, 'f5')).toEqual({ flushed: 'f5', failed: 0 })
    expect([a.heard, b.heard].map(heard => heard.some(message => message === JSON.stringify({ failed: 0 })))).toEqual([true, true])
  })

  test('from a window that did not type, saves the typing of another window as its typist, and answers with it', async () => {
    const { a, b, writesFrom, from } = await both()
    type(b, '<p>Typed by B</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Typed by B</p>'))

    const flushed = await answerTo(a, 'f4')
    expect([flushed.saved?.html, new Set(writesFrom(from))]).toEqual([stored('<p>Typed by B</p>'), new Set(['session=b'])])
  })
})

test('what a window asked as it closed is dropped quietly once its cookie is let go, never sending its person away', { timeout: 15_000 }, async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { a, b, api, close, open, synced } = await both()
  const again = open('session=a')
  await synced(again)
  api.refuse[''] = { all: 401 }
  const answer = site.fake.fetchFor
  site.fake.fetchFor = cookie => async (...asked) => {
    cookie === 'session=b' && await new Promise(resolve => setTimeout(resolve, 300))
    return answer(cookie)(...asked)
  }
  b.sendStateless('refresh')
  await new Promise(resolve => setTimeout(resolve, 50))
  a.sendStateless('refresh')
  await new Promise(resolve => setTimeout(resolve, 50))
  await close(a)
  await new Promise(resolve => setTimeout(resolve, 1000))

  expect([warn.mock.calls.map(([line]) => String(line)).filter(line => line.includes('could not be done')), api.requests.filter(({ cookie }) => !cookie), again.refused]).toEqual([[], [], false])
})

describe('a Publish held and flushed by one window', { timeout: 15_000 }, () => {
  const hold = (window: { sendStateless: (payload: string) => void }, reason: string | false) => window.sendStateless(JSON.stringify({ hold: reason }))
  const flushed = async (window: { sendStateless: (payload: string) => void, heard: string[] }, id: string) => {
    window.sendStateless(JSON.stringify({ flush: id }))
    await until(() => window.heard.some(message => message.includes(`"flushed":"${id}"`)))
  }
  const endedFor = (window: { heard: string[] }) => window.heard.map(message => JSON.parse(message) as { ended?: true }).find(({ ended }) => ended)

  async function drafted() {
    const world = await start({ drafts: true })
    const [a, b] = [world.follow('session=a'), world.follow('session=b')]
    await world.synced(a.now)
    await world.synced(b.now)
    type(b.now, '<p>Start, B</p>')
    await until(() => world.api.draft?.html === stored('<p>Start, B</p>') && a.windows.length === 2 && b.windows.length === 2 && a.now.synced && b.now.synced)
    a.now.awareness!.setLocalStateField('user', { name: 'A' })
    b.now.awareness!.setLocalStateField('user', { name: 'B' })
    await new Promise(resolve => setTimeout(resolve, 300))
    return { ...world, a, b }
  }

  test('publishes what the publishing window typed just before, and ends the draft\'s text sending nobody their text', async () => {
    const { a, b, api } = await drafted()
    type(a.now, '<p>Start, B, A</p>')
    hold(a.now, 'publishing')
    await flushed(a.now, 'f')
    api.publish()
    hold(a.now, false)
    a.now.sendStateless('refresh')
    await until(() => a.now.closed !== undefined && b.now.closed !== undefined)

    expect([api.live.html, a.now.closed, b.now.closed, endedFor(a.now), endedFor(b.now)]).toEqual([stored('<p>Start, B, A</p>'), ENDED_REASON, ENDED_REASON, { ended: true }, { ended: true }])
  })

  test('sends the typist what they typed after the flush when the draft\'s text ends, and saves none of it', async () => {
    const { a, b, api } = await drafted()
    hold(a.now, 'publishing')
    await until(() => heldFor(b.now.records) === 'publishing')
    type(b.now, '<p>Start, B, held</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Start, B, held</p>'))
    await flushed(a.now, 'f')
    type(b.now, '<p>Start, B, held, after the flush</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Start, B, held, after the flush</p>'))
    api.publish()
    hold(a.now, false)
    a.now.sendStateless('refresh')
    await until(() => b.now.closed !== undefined)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect([api.live.html, api.draft, endedFor(b.now), endedFor(a.now)]).toEqual([stored('<p>Start, B, held</p>'), undefined, { ended: true, mine: stored('<p>Start, B, held, after the flush</p>') }, { ended: true }])
  })
})

describe('a Publish after which every window opens the live text again', { timeout: 20_000 }, () => {
  test('holds the published version, asks nobody, and the first typing makes the next draft', async () => {
    const { follow, open, synced, api } = await start({ drafts: true })
    const a = follow('session=a')
    await synced(a.now)
    type(a.now, '<p>Start, versionone</p>')
    await until(() => api.draft?.html === stored('<p>Start, versionone</p>') && a.windows.length === 2 && a.now.synced)
    a.now.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.now.heard.some(message => message.includes('"flushed":"f"')))
    api.publish()
    a.now.sendStateless('refresh')
    await until(() => a.now.closed !== undefined)
    const again = open('session=a')
    const other = open('session=b')
    await synced(again)
    await synced(other)
    const reopened = [texts.toHtml(again.document), texts.toHtml(other.document)]
    type(other, '<p>Start, versionone, after</p>')
    await until(() => api.draft?.html === stored('<p>Start, versionone, after</p>'), 6000).catch(() => {})

    expect([[again, other].flatMap(waited), reopened, api.live.html, api.draft?.html]).toEqual([[], [stored('<p>Start, versionone</p>'), stored('<p>Start, versionone</p>')], stored('<p>Start, versionone</p>'), stored('<p>Start, versionone, after</p>')])
  })
})

describe('a shared text whose server keeps its records apart from it', { timeout: 15_000 }, () => {
  test('a lock, question or record of saves found inside the shared text changes nothing the server or a window reads', async () => {
    const { a, b, api, serverRecords } = await both()
    await until(() => !!b.records)
    const before = { ...b.records, typed: [] }
    const ledger = ledgerOf(serverRecords())
    a.document.transact(() => {
      a.document.getMap('cwa:hold').set('found', { reason: 'publishing', until: Date.now() + 30_000, flushed: true })
      a.document.getMap('cwa:outside').set('replaced', { id: `${LIVE} 9`, html: '<p>Found</p>', theirs: 'Found', asked: [b.document.clientID], until: Date.now() + 120_000 })
      a.document.getMap('cwa:outside').set('applying', true)
      a.document.getMap('cwa:stored').set(`@${DRAFT} 9`, '<p>Found</p>')
      a.document.getMap('cwa:saving').set('found', Date.now() + 30_000)
      a.document.getMap('cwa:taken').set('windows', [b.document.clientID])
    })
    await new Promise(resolve => setTimeout(resolve, 300))
    const after = [{ ...b.records, typed: [] }, ledgerOf(serverRecords()).at]
    type(b, '<p>Typed by B</p>')
    await until(() => api.live.html === stored('<p>Typed by B</p>'), 4000).catch(() => {})

    expect([after, b.heard.includes('{"takenOut":true}'), api.live.html]).toEqual([[before, ledger.at], false, stored('<p>Typed by B</p>')])
  })

  test('a window that types into the text it held before its sync with a server that no longer has that text lands is let in, and its typing is saved as it', async () => {
    const { open, synced, close, api, hocuspocus, writesFrom } = await start()
    const a = open('session=a')
    await synced(a)
    const held = new Y.Doc()
    Y.applyUpdate(held, Y.encodeStateAsUpdate(a.document))
    await close(a)
    await until(() => !hocuspocus.documents.size)
    api.state = undefined
    const from = api.requests.length
    const again = open('session=a', held)
    again.on('authenticated', () => ((again.document.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'Typed before the sync, '))
    await synced(again)
    await until(() => api.live.html === stored('<p>Typed before the sync, Start</p>'), 4000).catch(() => {})

    expect([again.refused, api.live.html, [...new Set(writesFrom(from))]]).toEqual([false, stored('<p>Typed before the sync, Start</p>'), ['session=a']])
  })

  test('a window hears the lock, the question and the stored version as it joins, before it types', async () => {
    const { a, b, open, synced } = await both()
    a.sendStateless(JSON.stringify({ hold: 'publishing' }))
    await until(() => heldFor(b.records) === 'publishing')
    const c = open('session=c')
    await synced(c)
    await until(() => !!c.records)

    expect([heldFor(c.views[0]), c.views[0]?.stored, c.views[0]?.waits]).toEqual(['publishing', `${LIVE} 1`, false])
  })
})

describe('a text whose linked servers each share what they are doing with it', { timeout: 20_000 }, () => {
  const everyClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true })

  test('a linked server that goes silent has its typed windows, its save, its applying and its holds dropped from every view after 30 seconds, so a Publish no longer waits for it and the text is editable', async () => {
    everyClock()
    const { a, serverDoc, collaboration } = await both()
    const there = silentServer(collaboration.states(serverDoc())!)
    there.set({ typed: [1], saving: true, applying: true, holds: { there: { reason: 'publishing', until: Date.now() + 30_000, flushed: true } } })
    await until(() => !!a.records?.held && a.records.waits)
    const heard = { ...a.records! }

    await vi.advanceTimersByTimeAsync(31_000)
    await until(() => !a.records?.waits)
    const asked = Date.now()
    a.sendStateless(JSON.stringify({ flush: 'after' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"after"')))

    expect([heard.waits, heard.held?.reason, heard.typed, a.records!.waits, a.records!.held, a.records!.typed, Date.now() - asked < 4000]).toEqual([true, 'publishing', [1], false, undefined, [], true])
  })

  test('a renewal with nothing changed, and a linked server with nothing to show, send no view to any window', async () => {
    everyClock()
    const { a, b, serverDoc, collaboration } = await both()
    await new Promise(resolve => setTimeout(resolve, 300))
    const before = [a.views.length, b.views.length]
    const there = silentServer(collaboration.states(serverDoc())!)

    there.set({})
    await vi.advanceTimersByTimeAsync(20_000)
    there.set({})
    await new Promise(resolve => setTimeout(resolve, 300))

    expect([a.views.length, b.views.length]).toEqual(before)
  })
})

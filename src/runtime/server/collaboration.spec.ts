import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Extension } from '@hocuspocus/server'
import { DRAFT, fakeApi, LIVE, reaches, serve, texts, type, until } from '../../../test/utils/site-collaboration'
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

const site = vi.hoisted(() => ({ fake: undefined as unknown as ReturnType<typeof import('../../../test/utils/site-collaboration').fakeApi>, settings: {} as Record<string, unknown> }))

vi.mock('#imports', () => ({ useNitroApp: () => ({ hooks: { callHook: async () => {} } }), useRuntimeConfig: () => ({ cwa: site.settings }) }))
vi.mock('@cwa/nuxt/server', () => ({ createCwaServerFetch: ({ cookie }: { cookie: string }) => site.fake.fetchFor(cookie) }))

const running: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map(stop => stop()))
  vi.useRealTimers()
  site.settings = {}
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

  test.fails('typing of somebody refused after their save stored the text\'s state, but before its HTML, does not come back once the text unloads and opens again (fails: who stores the text once their typing is taken back out is a design change)', async () => {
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

describe('a live text whose draft is permanently deleted', { timeout: 15_000 }, () => {
  async function typedIntoDraft() {
    const world = await start({ drafts: true })
    const a = world.open('session=a')
    await world.synced(a)
    type(a, '<p>Start typed</p>')
    await until(() => world.api.draft?.html === stored('<p>Start typed</p>') && !!a.records?.draft)
    await new Promise(resolve => setTimeout(resolve, 300))
    world.api.draft = undefined
    return { ...world, a }
  }

  async function typedIntoDraftAfterAPublish() {
    const world = await start({ drafts: true })
    const a = world.open('session=a')
    await world.synced(a)
    type(a, '<p>Start, published</p>')
    await until(() => world.api.draft?.html === stored('<p>Start, published</p>'))
    await new Promise(resolve => setTimeout(resolve, 300))
    world.api.publish()
    type(a, '<p>Start, published, DD0822</p>')
    await until(() => world.api.draft?.html === stored('<p>Start, published, DD0822</p>') && a.records?.draft?.iri === world.api.draft?.iri)
    await new Promise(resolve => setTimeout(resolve, 300))
    const iri = world.api.draft!.iri
    world.api.draft = undefined
    return { ...world, a, iri }
  }

  test('a draft deleted while its window has typing in it not yet saved asks nobody, and the window holds the live version, editable at once', async () => {
    const { a, api, iri } = await typedIntoDraftAfterAPublish()
    a.awareness!.setLocalStateField('user', { name: 'A' })
    await new Promise(resolve => setTimeout(resolve, 100))
    api.draft = { iri, html: stored('<p>Start, published, DD0822</p>'), version: 1 }
    type(a, '<p>Start, published, DD0822 unsaved</p>')
    api.draft = undefined
    a.sendStateless('refresh')
    await until(() => texts.toHtml(a.document) === stored('<p>Start, published</p>')).catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 900))

    expect([texts.toHtml(a.document), a.records?.waits, a.records?.question, api.draft]).toEqual([stored('<p>Start, published</p>'), false, undefined, undefined])
  })

  test('a refresh after the draft that followed a Publish is deleted holds the live version, and the state saved says so', async () => {
    const { a, api } = await typedIntoDraftAfterAPublish()
    a.sendStateless('refresh')
    await until(() => !a.records?.draft && api.state?.htmlHash === texts.hash(stored('<p>Start, published</p>'))).catch(() => {})

    expect([texts.toHtml(a.document), a.records?.draft, api.state?.htmlHash]).toEqual([stored('<p>Start, published</p>'), undefined, texts.hash(stored('<p>Start, published</p>'))])
  })

  test('a refresh asked for by the only window just before it closes still saves the state as the live version, so the text opened again holds it', async () => {
    const { a, api, open, synced, close, hocuspocus } = await typedIntoDraftAfterAPublish()
    a.sendStateless('refresh')
    await close(a)
    await until(() => !hocuspocus.documents.size)
    const again = open('session=a')
    await synced(again)

    expect([api.state?.htmlHash, texts.toHtml(again.document), again.records?.draft]).toEqual([texts.hash(stored('<p>Start, published</p>')), stored('<p>Start, published</p>'), undefined])
  })

  test('a window that opens it once it unloaded before the draft that followed a Publish was deleted holds the live version, and nothing of the deleted draft is saved', async () => {
    const world = await start({ drafts: true })
    const a = world.open('session=a')
    await world.synced(a)
    type(a, '<p>Start, published</p>')
    await until(() => world.api.draft?.html === stored('<p>Start, published</p>'))
    await new Promise(resolve => setTimeout(resolve, 300))
    world.api.publish()
    type(a, '<p>Start, published, DD0822</p>')
    await until(() => world.api.draft?.html === stored('<p>Start, published, DD0822</p>') && a.records?.draft?.iri === world.api.draft?.iri)
    await new Promise(resolve => setTimeout(resolve, 300))
    await world.close(a)
    await until(() => !world.hocuspocus.documents.size)
    world.api.draft = undefined
    const again = world.open('session=a')
    await world.synced(again)
    await new Promise(resolve => setTimeout(resolve, 1500))

    expect([texts.toHtml(again.document), again.records?.draft, world.api.draft, world.api.state?.htmlHash]).toEqual([stored('<p>Start, published</p>'), undefined, undefined, texts.hash(stored('<p>Start, published</p>'))])
  })

  test('the first save into a published text reads nothing from the API after its HTML is written', async () => {
    const { open, synced, api } = await start({ drafts: true })
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start!</p>')
    await until(() => api.draft?.html === stored('<p>Start!</p>'))
    await new Promise(resolve => setTimeout(resolve, 1500))
    const written = api.requests.findIndex(({ method, request }) => method === 'PATCH' && request === LIVE)

    expect(api.requests.slice(written).filter(({ method }) => method === 'GET')).toEqual([])
  })

  test('a refresh whose read of the published address answers the live version while the draft is still there keeps the draft and the typing', async () => {
    const { open, synced, api } = await start({ drafts: true })
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start typed</p>')
    await until(() => api.draft?.html === stored('<p>Start typed</p>') && !!a.records?.draft)
    await new Promise(resolve => setTimeout(resolve, 600))
    api.servesLive = true
    const outside: string[] = []
    a.views.length = 0
    a.sendStateless('refresh')
    await new Promise(resolve => setTimeout(resolve, 600))
    type(a, '<p>Start typed more</p>')
    await until(() => api.draft?.html === stored('<p>Start typed more</p>'), 3000).catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 600))
    outside.push(...waited(a))

    expect([outside, texts.toHtml(a.document), api.draft?.html, api.live.html, api.state?.htmlHash]).toEqual([[], stored('<p>Start typed more</p>'), stored('<p>Start typed more</p>'), '<p>Start</p>', texts.hash(stored('<p>Start typed more</p>'))])
  })

  test('a refresh while the draft the text names is still there changes nothing in the text', async () => {
    const { open, synced, api, serverDoc, serverRecords, serverStates, handled } = await start({ drafts: true })
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start typed</p>')
    await until(() => api.draft?.html === stored('<p>Start typed</p>') && !!a.records?.draft)
    await new Promise(resolve => setTimeout(resolve, 600))
    const heard: unknown[] = []
    serverDoc().on('update', update => heard.push(update))
    a.sendStateless('refresh')
    await handled('refresh')

    expect([heard.length, viewOf(serverRecords(), serverStates(), LIVE).draft?.iri]).toEqual([0, DRAFT])
  })

  test('a window that asks for a refresh holds the live version, and is no longer behind a draft', async () => {
    const { a } = await typedIntoDraft()
    a.sendStateless('refresh')

    await until(() => texts.toHtml(a.document) === stored('<p>Start</p>')).catch(() => {})
    expect([texts.toHtml(a.document), a.records?.draft]).toEqual([stored('<p>Start</p>'), undefined])
  })

  test('a window that takes its typing back out, and asks for a refresh before that is saved, is no longer behind the deleted draft', async () => {
    const { a } = await typedIntoDraft()
    type(a, '<p>Start</p>')
    a.sendStateless('refresh')
    await new Promise(resolve => setTimeout(resolve, 1500))

    expect([texts.toHtml(a.document), a.records?.draft]).toEqual([stored('<p>Start</p>'), undefined])
  })

  test('a window that opens it again after the text unloaded holds the live version, and is no longer behind a draft', async () => {
    const { a, open, synced, close, hocuspocus } = await typedIntoDraft()
    a.sendStateless('refresh')
    await until(() => texts.toHtml(a.document) === stored('<p>Start</p>')).catch(() => {})
    await close(a)
    await until(() => !hocuspocus.documents.size)
    const again = open('session=a')
    await synced(again)

    expect([texts.toHtml(again.document), again.records?.draft]).toEqual([stored('<p>Start</p>'), undefined])
  })

  test('a window that opens it once it unloaded before the delete holds the live version at once, and is no longer behind a draft', async () => {
    const world = await start({ drafts: true })
    const a = world.open('session=a')
    await world.synced(a)
    type(a, '<p>Start typed</p>')
    await until(() => world.api.draft?.html === stored('<p>Start typed</p>') && !!a.records?.draft)
    await new Promise(resolve => setTimeout(resolve, 300))
    await world.close(a)
    await until(() => !world.hocuspocus.documents.size)
    world.api.draft = undefined
    const again = world.open('session=a')
    await world.synced(again)

    expect([texts.toHtml(again.document), again.records?.draft]).toEqual([stored('<p>Start</p>'), undefined])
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
    const onServer = () => heldFor(viewOf(collaboration.records(doc)!, collaboration.states(doc)!, LIVE))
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
    const { open, synced, api, hocuspocus, collaboration } = await start({ drafts: true })
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.draft?.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const doc = [...hocuspocus.documents.values()][0]!
    const records = collaboration.records(doc)!
    const linked = { source: 'redis' }
    const elsewhere = silentServer(collaboration.states(doc)!)
    elsewhere.set({ saving: true })
    const asked = Date.now()
    const answered = answerTo(a, 'f-elsewhere')
    await new Promise(resolve => setTimeout(resolve, 400))
    api.draft = { iri: DRAFT, html: stored('<p>Start A, B</p>'), version: 2 }
    doc.transact(() => texts.replace(doc, '<p>Start A, B</p>'), linked)
    setLedger(records, { ...ledgerOf(records), at: { iri: DRAFT, version: 2, html: stored('<p>Start A, B</p>') } }, linked)
    elsewhere.set({ saving: false })
    const flushed = await answered

    expect([flushed.saved?._metadata?.version, flushed.saved?.html, Date.now() - asked >= 400]).toEqual([2, stored('<p>Start A, B</p>'), true])
  })

  test('with no save in flight on any server, is answered at once', async () => {
    const { open, synced, api } = await start({ drafts: true })
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Start A</p>')
    await until(() => api.draft?.html === stored('<p>Start A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    const asked = Date.now()
    const flushed = await answerTo(a, 'f-alone')

    expect([flushed.saved?._metadata?.version, Date.now() - asked < 300]).toEqual([1, true])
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

  async function drafted() {
    const world = await both({ drafts: true })
    world.a.awareness!.setLocalStateField('user', { name: 'A' })
    world.b.awareness!.setLocalStateField('user', { name: 'B' })
    type(world.b, '<p>Start, B</p>')
    await until(() => world.api.draft?.html === stored('<p>Start, B</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    world.api.servesLive = true
    world.a.views.length = 0
    return { ...world, replaced: () => waited(world.a), publish: () => world.api.publish() }
  }

  test('publishes what the publishing window typed just before, and keeps it in its window', async () => {
    const { a, b, api, publish, replaced } = await drafted()
    type(a, '<p>Start, B, A</p>')
    hold(a, 'publishing')
    await flushed(a, 'f')
    publish()
    hold(a, false)
    a.sendStateless('refresh')
    await new Promise(resolve => setTimeout(resolve, 1000))

    expect([api.live.html, texts.toHtml(a.document), texts.toHtml(b.document), replaced()]).toEqual([stored('<p>Start, B, A</p>'), stored('<p>Start, B, A</p>'), stored('<p>Start, B, A</p>'), []])
  })

  test.each([['the publishing window', 'a'], ['the typist', 'b']] as const)('keeps typing that came after the flush once %s reads the text again after the publish, and saves it as the typist into the next draft', async (_, who) => {
    const world = await drafted()
    const { a, b, api, publish, replaced, writesFrom } = world
    hold(a, 'publishing')
    await until(() => heldFor(b.records) === 'publishing')
    type(b, '<p>Start, B, held</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Start, B, held</p>'))
    await flushed(a, 'f')
    type(b, '<p>Start, B, held, after the flush</p>')
    await until(() => texts.toHtml(a.document) === stored('<p>Start, B, held, after the flush</p>'))
    publish()
    const from = api.requests.length
    hold(a, false)
    await until(() => heldFor(b.records) === undefined)
    type(b, '<p>Start, B, held, after the flush, released</p>')
    world[who].sendStateless('refresh')

    await until(() => api.draft?.html === stored('<p>Start, B, held, after the flush, released</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    expect([api.live.html, texts.toHtml(a.document), texts.toHtml(b.document), replaced(), [...new Set(writesFrom(from))]]).toEqual([stored('<p>Start, B, held</p>'), stored('<p>Start, B, held, after the flush, released</p>'), stored('<p>Start, B, held, after the flush, released</p>'), [], ['session=b']])
  })
})

describe('a Publish after which every window closes and opens the text again', { timeout: 20_000 }, () => {
  test('changes nothing from outside, wipes no word in either window, and saves what each types after it at once', async () => {
    const { a, b, api, open, synced, close, hocuspocus } = await both({ drafts: true })
    type(b, '<p>Start, B</p>')
    await until(() => api.draft?.html === stored('<p>Start, B</p>'))
    type(a, '<p>Start, B, versionone</p>')
    await until(() => api.draft?.html === stored('<p>Start, B, versionone</p>'))
    a.sendStateless(JSON.stringify({ hold: 'publishing' }))
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    api.publish()
    a.sendStateless(JSON.stringify({ hold: false }))
    b.sendStateless('refresh')
    a.sendStateless('refresh')
    await new Promise(resolve => setTimeout(resolve, 300))
    await close(a)
    await close(b)
    await until(() => !hocuspocus.documents.size)
    const a2 = open('session=a')
    const b2 = open('session=b')
    await synced(a2)
    await synced(b2)
    const reopened = [texts.toHtml(a2.document), texts.toHtml(b2.document)]
    type(b2, '<p>Start, B, versionone, after</p>')
    const typedAt = Date.now()
    await until(() => api.draft?.html === stored('<p>Start, B, versionone, after</p>'), 6000).catch(() => {})
    const outside = [a, b, a2, b2].flatMap(waited)

    expect([outside, reopened, texts.toHtml(a2.document), api.live.html, api.draft?.html, Date.now() - typedAt < 3000]).toEqual([[], [stored('<p>Start, B, versionone</p>'), stored('<p>Start, B, versionone</p>')], stored('<p>Start, B, versionone, after</p>'), stored('<p>Start, B, versionone</p>'), stored('<p>Start, B, versionone, after</p>'), true])
  })
  test('with the publisher closing at once and the other window reopening while it types, changes nothing from outside and wipes no word', async () => {
    const { a, b, api, open, synced, close } = await both({ drafts: true })
    type(a, '<p>Start, versionone</p>')
    await until(() => api.draft?.html === stored('<p>Start, versionone</p>'))
    a.sendStateless(JSON.stringify({ hold: 'publishing' }))
    await until(() => heldFor(b.records) === 'publishing')
    type(b, '<p>Start, versionone, B held</p>')
    a.sendStateless(JSON.stringify({ flush: 'f' }))
    await until(() => a.heard.some(message => message.includes('"flushed":"f"')))
    api.publish()
    await close(a)
    b.sendStateless('refresh')
    type(b, '<p>Start, versionone, B held, B after</p>')
    await new Promise(resolve => setTimeout(resolve, 100))
    await close(b)
    const b2 = open('session=b')
    await synced(b2)
    const reopened = texts.toHtml(b2.document)
    await until(() => api.draft?.html === stored('<p>Start, versionone, B held, B after</p>'), 6000).catch(() => {})
    const outside = [b, b2].flatMap(waited)

    expect([outside, reopened, texts.toHtml(b2.document), api.live.html, api.draft?.html]).toEqual([[], stored('<p>Start, versionone, B held, B after</p>'), stored('<p>Start, versionone, B held, B after</p>'), stored('<p>Start, versionone, B held</p>'), stored('<p>Start, versionone, B held, B after</p>')])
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
      a.document.getMap('cwa:outside').set('replaced', { id: 'l 9', html: '<p>Found</p>', theirs: 'Found', asked: [b.document.clientID], until: Date.now() + 120_000 })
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

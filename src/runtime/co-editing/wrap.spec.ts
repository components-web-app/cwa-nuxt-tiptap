import { afterEach, describe, expect, test, vi } from 'vitest'
import { createCwaEventsDouble, CWA_PRIORITY } from '../../../test/utils/cwa-events-double'
import { wrapActions, WRAPPED } from './actions'
import { createActionWrapper, GO_MS, opUrl, postOver, tabTargets } from './wrap'
import type { Action, OpAnswer, OpRequest, Room, Target } from './wrap'
import type { Messages } from './protocol'

const made = vi.hoisted(() => ({ known: [] as string[], synced: new Map<string, unknown>(), gens: new Map<string, number>() }))
vi.mock('./socket', () => ({
  knownTexts: () => made.known,
  holdSynced: (text: string) => made.synced.get(text),
  genOf: (text: string) => made.gens.get(text) ?? 0,
}))

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'
const OTHER = '/component/html_contents/2'
const publish: Action = { name: 'publish', iri: LIVE, targetIri: DRAFT }

afterEach(() => {
  vi.useRealTimers()
  made.known = []
  made.synced.clear()
  made.gens.clear()
})

function room() {
  const sent: Messages['fromWindow'][] = []
  const listeners = new Set<(message: Messages['toWindow']) => void>()
  const state = { ended: false }
  const shared: Room = {
    ended: () => state.ended,
    send: message => sent.push(message),
    heard: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return { shared, sent, tell: (message: Messages['toWindow']) => [...listeners].forEach(listener => listener(message)), end: () => state.ended = true }
}

function wrapper(targets: Target[], answers: OpAnswer[] = []) {
  const posted: OpRequest[] = []
  let ids = 0
  const wrapped = createActionWrapper({
    targets: () => targets,
    post: async (request) => {
      posted.push(request)
      return answers.shift() ?? { done: true }
    },
    newId: () => `op-${++ids}`,
  })
  return { wrapped, posted }
}

const unlockOf = (opId: string): Messages['toWindow'] => ({ type: 'unlock', opId, ops: 1, changed: true, sv: new Uint8Array(), edit: new Uint8Array(), base: new Uint8Array(), takeOut: new Uint8Array(), prior: new Uint8Array() })
const startOf = (sent: Messages['fromWindow'][]) => sent.find(message => message.type === 'start') as Extract<Messages['fromWindow'], { type: 'start' }>

describe('the action wrapper', () => {
  test('the plugin registers one INNERMOST wrap for each of publish, delete and restore, and loads its runner only when one runs', async () => {
    const { events } = createCwaEventsDouble()
    const order: string[] = []
    const run = vi.fn(async (_action: never, next: () => Promise<unknown>) => {
      order.push('ours')
      return next()
    })
    events.wrap('publish', async (_action, next) => {
      order.push('outer')
      return next()
    })
    wrapActions(events as never, CWA_PRIORITY.INNERMOST, run)
    const loadedBefore = run.mock.calls.length

    await events.run(publish, async () => order.push('action'))
    await events.run({ name: 'delete', iri: LIVE, targetIri: LIVE, recoverable: false }, async () => undefined)
    await events.run({ name: 'restore', iri: LIVE, targetIri: LIVE, from: 'history' }, async () => undefined)
    await events.run({ name: 'add', iri: LIVE, targetIri: LIVE }, async () => undefined)

    expect([WRAPPED, loadedBefore, run.mock.calls.length, order.slice(0, 3)]).toEqual([['publish', 'delete', 'restore'], 0, 3, ['outer', 'ours', 'action']])
  })

  test.each([
    ['a delete to Trash', { name: 'delete', iri: LIVE, targetIri: LIVE, recoverable: true }],
    ['a restore from Trash', { name: 'restore', iri: LIVE, targetIri: LIVE, from: 'trash' }],
    ['an add', { name: 'add', iri: LIVE, targetIri: LIVE }],
  ] as [string, Action][])('%s just calls next(), with nothing sent', async (_, action) => {
    const open = room()
    const { wrapped, posted } = wrapper([{ iri: LIVE, field: 'html', gen: 0, room: open.shared }, { iri: LIVE, field: 'title', gen: 0 }])

    expect([await wrapped(action, async () => 'done'), open.sent, posted]).toEqual(['done', [], []])
  })

  test('any other action sends start for its text, and calls next() only on go', async () => {
    const open = room()
    const { wrapped } = wrapper([{ iri: DRAFT, field: 'html', gen: 2, room: open.shared }])
    const action = vi.fn(async () => 'published')

    const running = wrapped({ ...publish, at: '2027-01-01T00:00:00Z' }, action)
    await Promise.resolve()
    const before = action.mock.calls.length
    open.tell({ type: 'go', opId: 'other-op' })
    await Promise.resolve()
    const otherGo = action.mock.calls.length
    open.tell({ type: 'go', opId: startOf(open.sent).opId })

    expect([await running, before, otherGo, action.mock.calls.length, startOf(open.sent).op]).toEqual(['published', 0, 0, 1, { kind: 'publish', iri: LIVE, targetIri: DRAFT, at: '2027-01-01T00:00:00Z' }])
  })

  test('the room an action runs over is held open until the owner unlocks it, so the owner can still read and seed through it after the action, also when the editor closed', async () => {
    const open = room()
    const release = vi.fn()
    const { wrapped } = wrapper([{ iri: DRAFT, field: 'html', gen: 0, room: open.shared, release }])
    const running = wrapped(publish, async () => 'published')
    await Promise.resolve()
    const opId = startOf(open.sent).opId
    open.tell({ type: 'lock', opId, until: Date.now() + 20_000 })
    open.tell({ type: 'go', opId })
    const result = await running
    const afterDone = [open.sent.at(-1)?.type, release.mock.calls.length]
    open.tell(unlockOf('other-op'))
    await new Promise(resolve => setTimeout(resolve, 0))
    const afterOther = release.mock.calls.length
    open.tell(unlockOf(opId))
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([result, afterDone, afterOther, release.mock.calls.length]).toEqual(['published', ['done', 0], 0, 1])
  })

  test.each([['locked', true], ['never locked', false]])('a done for a room %s whose join ended after go, as when its connection dropped, goes as a plain request, so the owner hears it and every window is unlocked', async (_, locks) => {
    const open = room()
    const release = vi.fn()
    const { wrapped, posted } = wrapper([{ iri: DRAFT, field: 'html', gen: 2, room: open.shared, release }])
    const running = wrapped(publish, async () => {
      open.end()
      return 'published'
    })
    await Promise.resolve()
    const opId = startOf(open.sent).opId
    locks && open.tell({ type: 'lock', opId, until: Date.now() + 20_000 })
    open.tell({ type: 'go', opId })
    const result = await running
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([result, open.sent.map(({ type }) => type), posted.map(({ iri, field, gen, body }) => [iri, field, gen, body]), release.mock.calls.length]).toEqual(['published', ['start'], [[DRAFT, 'html', 2, { type: 'done', opId, ok: true }]], 1])
  })

  test('a room the action never locked, as an older room of the text, is let go as soon as the action is done, so nothing keeps it open', async () => {
    const open = room()
    const release = vi.fn()
    const { wrapped } = wrapper([{ iri: DRAFT, field: 'html', gen: 0, room: open.shared, release }])
    const running = wrapped(publish, async () => 'published')
    await Promise.resolve()
    open.tell({ type: 'go', opId: startOf(open.sent).opId })
    await running
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([open.sent.at(-1)?.type, release.mock.calls.length]).toEqual(['done', 1])
  })

  test('a room whose unlock never comes is let go 15 s after the action', async () => {
    vi.useFakeTimers()
    const open = room()
    const release = vi.fn()
    const { wrapped } = wrapper([{ iri: DRAFT, field: 'html', gen: 0, room: open.shared, release }])
    const running = wrapped(publish, async () => 'published')
    await Promise.resolve()
    open.tell({ type: 'lock', opId: startOf(open.sent).opId, until: Date.now() + 20_000 })
    open.tell({ type: 'go', opId: startOf(open.sent).opId })
    await running
    await vi.advanceTimersByTimeAsync(GO_MS - 1)
    const before = release.mock.calls.length
    await vi.advanceTimersByTimeAsync(1)

    expect([before, release.mock.calls.length]).toEqual([0, 1])
  })

  test('fail, or 15 s with no go, throws and nothing runs, and the owner is told it is over so it never waits', async () => {
    vi.useFakeTimers()
    const failing = room()
    const silent = room()
    const action = vi.fn(async () => 'published')
    const failed = wrapper([{ iri: LIVE, field: 'html', gen: 0, room: failing.shared }]).wrapped(publish, action).catch(error => error.message)
    failing.tell({ type: 'fail', opId: startOf(failing.sent).opId, reason: 'refused' })
    const timedOut = wrapper([{ iri: LIVE, field: 'html', gen: 0, room: silent.shared }]).wrapped(publish, action).catch(error => error.message)
    await vi.advanceTimersByTimeAsync(GO_MS - 1)
    let early = true
    timedOut.then(() => early = false)
    await Promise.resolve()
    const waited = early
    await vi.advanceTimersByTimeAsync(1)

    expect([await failed, waited, await timedOut, action.mock.calls.length, silent.sent.at(-1)]).toEqual(['refused', true, 'timeout', 0, { type: 'done', opId: startOf(silent.sent).opId, ok: false }])
  })

  test('a text that fails stops the action for every text, and those that went are told it did not run', async () => {
    const one = room()
    const other = room()
    const action = vi.fn(async () => 'published')
    const running = wrapper([{ iri: LIVE, field: 'html', gen: 0, room: one.shared }, { iri: LIVE, field: 'title', gen: 0, room: other.shared }]).wrapped(publish, action).catch(error => error.message)
    one.tell({ type: 'go', opId: startOf(one.sent).opId })
    other.tell({ type: 'fail', opId: startOf(other.sent).opId, reason: 'refused' })

    expect([await running, action.mock.calls.length, one.sent.at(-1)]).toEqual(['refused', 0, { type: 'done', opId: startOf(one.sent).opId, ok: false }])
  })

  test.each([
    ['worked', async () => 'published', true],
    ['failed', async () => Promise.reject(new Error('412')), false],
  ] as [string, () => Promise<unknown>, boolean][])('after next() the wrapper sends done saying the action %s', async (_, action, ok) => {
    const open = room()
    const running = wrapper([{ iri: LIVE, field: 'html', gen: 0, room: open.shared }]).wrapped(publish, action).catch(() => undefined)
    open.tell({ type: 'go', opId: startOf(open.sent).opId })
    await running

    expect(open.sent.map(message => message.type === 'done' ? message.ok : message.type)).toEqual(['start', ok])
  })

  test('with no editor open, start goes as a plain request, and done follows it once the action has run', async () => {
    const { wrapped, posted } = wrapper([{ iri: DRAFT, field: 'html', gen: 3 }], [{ go: true }])

    expect(await wrapped(publish, async () => 'published')).toBe('published')
    expect(posted.map(({ iri, field, gen, body }) => [iri, field, gen, body.type, body.type === 'done' ? body.ok : body.op.kind])).toEqual([[DRAFT, 'html', 3, 'start', 'publish'], [DRAFT, 'html', 3, 'done', true]])
  })

  test('a plain request goes to the site\'s own route, with the admin\'s cookie and the message as the room would carry it', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ go: true })))
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal

    const answer = await postOver('/admin/')({ iri: DRAFT, field: 'html', gen: 1, body: { type: 'start', opId: 'op-1', op: { kind: 'delete', iri: LIVE, targetIri: DRAFT } } }, signal)

    const [url, init] = fetch.mock.calls[0]!
    expect([answer, url, init.method, init.credentials, init.signal, JSON.parse(init.body as string)]).toEqual([{ go: true }, '/admin/_cwa/collaboration/op', 'POST', 'same-origin', signal, { iri: DRAFT, field: 'html', gen: 1, body: { type: 'start', opId: 'op-1', op: { kind: 'delete', iri: LIVE, targetIri: DRAFT } } }])
    expect(opUrl('/')).toBe('/_cwa/collaboration/op')
  })

  test('a plain request unanswered within 15 s is given up, so its server aborts the operation', async () => {
    vi.useFakeTimers()
    let aborted = false
    const action = vi.fn(async () => 'published')
    const wrapped = createActionWrapper({
      targets: () => [{ iri: LIVE, field: 'html', gen: 0 }],
      post: (_request, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => {
        aborted = true
        reject(new Error('aborted'))
      })),
      newId: () => 'op-1',
    })
    const running = wrapped(publish, action).catch(error => error.message)
    await vi.advanceTimersByTimeAsync(GO_MS)

    expect([await running, aborted, action.mock.calls.length]).toEqual(['unanswered', true, 0])
  })
})

describe('the texts an action runs through', () => {
  const published = (iri: string) => iri === DRAFT ? LIVE : undefined

  test('a wrap around another component\'s action never locks this text', async () => {
    made.known = [`${LIVE}#html`, `${OTHER}#html`]
    const open = room()
    const { wrapped } = createActionWrapperFor(tabTargets(published), open.shared)

    await wrapped({ name: 'restore', iri: '/component/html_contents/3', targetIri: '/component/html_contents/3', from: 'history' }, async () => 'restored')

    expect(tabTargets(published)({ ...publish, iri: OTHER, targetIri: OTHER }).map(({ iri }) => iri)).toEqual([OTHER])
    expect(open.sent).toEqual([])
  })

  test('a restore from History, which names only the live version, starts over the text\'s room the tab holds synced', () => {
    const provider = { sendStateless: vi.fn(), on: vi.fn(), off: vi.fn() }
    made.known = [`${LIVE}#html`]
    made.synced.set(`${LIVE}#html`, { provider, release: vi.fn() })

    const targets = tabTargets(published)({ name: 'restore', iri: LIVE, targetIri: LIVE, from: 'history' })

    expect(targets.map(({ iri, room }) => [iri, !!room])).toEqual([[LIVE, true]])
  })

  test('an action on the draft runs through each text of its component, named by the published version, at the gen the tab knows', () => {
    const provider = { sendStateless: vi.fn(), on: vi.fn(), off: vi.fn() }
    made.known = [`${LIVE}#html`, `${LIVE}#title`, `${OTHER}#html`]
    made.synced.set(`${LIVE}#html`, { provider, release: vi.fn() })
    made.gens.set(`${LIVE}#html`, 4)

    const targets = tabTargets(published)({ name: 'delete', iri: DRAFT, targetIri: DRAFT, recoverable: false })

    expect(targets.map(({ iri, field, gen, room }) => [iri, field, gen, !!room])).toEqual([[LIVE, 'html', 4, true], [LIVE, 'title', 0, false]])
  })
})

function createActionWrapperFor(targets: (action: Action) => Target[], shared: Room) {
  return { wrapped: createActionWrapper({ targets: action => targets(action).map(target => ({ ...target, room: shared })), post: async () => ({ fail: 'unused' }), newId: () => 'op-1' }) }
}

import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { useConnection, ENDED_MESSAGE } from './connection'
import type { Shared } from './connection'
import { FLUSH_MS, serverSavesFor } from './server-saves'
import { ENDED_REASON, MOVED_REASON } from './shared-text'
import { createRecords, outsideOf, setLedger, viewOf } from '../server/text/records'
import { createServerStates, setMine } from '../server/text/server-state'
import type { ServerStates } from '../server/text/server-state'
import type { Ledger } from '../server/text/records'

type Listener = (payload: any) => void

const held = vi.hoisted(() => ({ providers: [] as any[], released: [] as string[], kept: [] as string[], names: [] as string[], synced: false }))
vi.mock('./socket', async () => {
  const { Doc } = await import('yjs')
  return {
    holdSharedText: (name: string, _baseURL: string, document?: InstanceType<typeof Doc>) => {
      const listeners = new Map<string, Set<Listener>>()
      const provider = {
        document: document ?? new Doc(),
        synced: held.synced,
        sent: [] as string[],
        listeners,
        on: (event: string, listener: Listener) => listeners.set(event, (listeners.get(event) ?? new Set()).add(listener)),
        off: (event: string, listener: Listener) => listeners.get(event)?.delete(listener),
        emit: (event: string, payload?: unknown) => listeners.get(event)?.forEach(listener => listener(payload)),
        sendStateless: (payload: string) => provider.sent.push(payload),
      }
      held.providers.push(provider)
      held.names.push(name)
      return { provider, release: ({ keepDocument = false } = {}) => (keepDocument ? held.kept : held.released).push(name) }
    },
  }
})

afterEach(() => {
  vi.useRealTimers()
  held.providers = []
  held.released = []
  held.kept = []
  held.names = []
})

const LIVE = '/component/1'

function serverRecords() {
  const records = createRecords()
  const states = createServerStates(records)
  const tell = (provider: { emit: (event: string, payload: unknown) => void }, change: (records: ReturnType<typeof createRecords>, states: ServerStates) => void = () => {}) => {
    change(records, states)
    provider.emit('stateless', { payload: JSON.stringify({ records: viewOf(records, states) }) })
  }
  return { records, tell }
}

const at = (version: number, claims: Ledger['claims'] = []): Ledger => ({ at: { iri: LIVE, version, html: '<p>A</p>' }, claims })

function connection(options: { synced?: boolean } = {}) {
  held.synced = options.synced ?? false
  const calls: unknown[][] = []
  const retries: (() => void)[] = []
  const asked: { keepMine: () => void, loadNew: () => void }[] = []
  const saver = {
    pending: () => calls.push(['pending']),
    saving: () => calls.push(['saving']),
    saved: () => calls.push(['saved']),
    failed: (message: string, retry?: () => void) => {
      retry && retries.push(retry)
      calls.push(['failed', message])
    },
    conflict: (options: { keepMine: () => void, loadNew: () => void }) => calls.push(['conflict']) && asked.push(options),
    resolved: () => calls.push(['resolved']),
  }
  const saves = serverSavesFor({ iri: () => '/component/1', saver: () => saver, provider: () => (connected.shared.value ?? connected.answering.value)?.provider, stored: () => undefined, store: () => {}, reopen: () => connected.retry() })
  const heard = vi.spyOn(saves, 'heard')
  const stopWaiting = vi.spyOn(saves, 'stopWaiting')
  const builds: [Shared, boolean, unknown][] = []
  const mine: string[] = []
  const keysMade: { stop: () => void }[] = []
  let bound = false
  const connected = useConnection({
    name: () => '/component/1#html',
    baseURL: '/',
    saver: () => saver,
    saves,
    writer: { writerOf: () => undefined, lastWrite: () => undefined },
    holdKeys: () => keysMade[keysMade.push({ stop: () => calls.push(['keys stopped']) }) - 1]!,
    bound: () => bound,
    focused: (): boolean => !!connected.shared.value,
    build: (shared, focus, keys) => {
      bound = true
      builds.push([shared, focus, keys])
    },
    askMine: text => mine.push(text),
  })
  const provider = () => held.providers.at(-1)
  return { ...connected, saves, calls, retries, asked, builds, heard, stopWaiting, provider, mine, keysMade }
}

const DRAFT = '/component/1-draft'

describe('a field\'s shared text that moves or ends', () => {
  test('moved to the draft its save made, goes on to the draft\'s text with the same document once the server closes it, and builds the editor again there', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(false)
    tell(text.provider())
    const first = text.provider()
    first.emit('stateless', { payload: JSON.stringify({ moved: DRAFT }) })
    const beforeClose = held.names.length
    first.emit('close', { event: { code: 1000, reason: MOVED_REASON } })
    tell(text.provider())

    expect([beforeClose, held.names, held.kept, text.provider().document === first.document, text.builds.length, text.builds[1]?.[1], text.holding.value]).toEqual([1, ['/component/1#html', `${DRAFT}#html`], ['/component/1#html'], true, 2, true, `${DRAFT}#html`])
  })

  test('a text the server closed only because a close the tab sent before reached it late is opened again afresh and the editor built on it', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(false)
    tell(text.provider())
    const first = text.provider()
    first.emit('close', { event: { code: 1000, reason: 'provider_initiated' } })
    tell(text.provider())

    expect([held.names, held.released, text.provider() === first, text.builds.length, text.holding.value, text.ended.value]).toEqual([['/component/1#html', '/component/1#html'], ['/component/1#html'], false, 2, '/component/1#html', false])
  })

  test('a text the window moved into with its document, closed only for a late close, is opened again with that document, keeping what was carried', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(false)
    tell(text.provider())
    const first = text.provider()
    first.emit('stateless', { payload: JSON.stringify({ moved: DRAFT }) })
    first.emit('close', { event: { code: 1000, reason: MOVED_REASON } })
    const moved = text.provider()
    moved.document.getText('carried').insert(0, 'typed')
    moved.emit('close', { event: { code: 1000, reason: 'provider_initiated' } })
    tell(text.provider())

    expect([held.names, held.kept, held.released, text.provider() === moved, text.provider().document === first.document, text.provider().document.getText('carried').toString(), text.holding.value]).toEqual([['/component/1#html', `${DRAFT}#html`, `${DRAFT}#html`], ['/component/1#html', `${DRAFT}#html`], [], false, true, 'typed', `${DRAFT}#html`])
  })

  test('a window focused on its text when a late close lets it go builds the editor opened again with the focus', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(true)
    tell(text.provider())
    text.provider().emit('close', { event: { code: 1000, reason: 'provider_initiated' } })
    tell(text.provider())

    expect(text.builds.map(([, focus]) => focus)).toEqual([true, true])
  })

  test('keys pressed before a text is opened again for a late close are typed into the editor built there', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(true)
    text.provider().emit('close', { event: { code: 1000, reason: 'provider_initiated' } })
    tell(text.provider())

    expect([text.builds.length, text.builds[0]?.[1], text.builds[0]?.[2] === text.keysMade[0]]).toEqual([1, true, true])
  })

  test('a text that ended is let go and never opened again, says so, and the window\'s own text from it is asked about once the next text is built', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(false)
    tell(text.provider())
    text.provider().emit('stateless', { payload: JSON.stringify({ ended: true, mine: '<p>Mine</p>' }) })
    text.provider().emit('close', { event: { code: 1000, reason: ENDED_REASON } })
    const after = [held.released, text.shared.value, text.ended.value, text.mine.length]
    text.connect(false)
    tell(text.provider())

    expect([after, held.names.length, text.calls.filter(([kind]) => kind === 'failed'), text.mine, text.ended.value]).toEqual([[['/component/1#html'], undefined, true, 0], 2, [['failed', ENDED_MESSAGE]], ['<p>Mine</p>'], false])
  })

  test('a draft\'s text that ends before the window it moved into it built there asks nothing on the next, as the server told it nothing of its own', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(false)
    tell(text.provider())
    text.provider().emit('stateless', { payload: JSON.stringify({ moved: DRAFT }) })
    text.provider().emit('close', { event: { code: 1000, reason: MOVED_REASON } })
    text.provider().emit('stateless', { payload: JSON.stringify({ ended: true }) })
    text.provider().emit('close', { event: { code: 1000, reason: ENDED_REASON } })
    text.connect(false)
    tell(text.provider())

    expect(text.mine).toEqual([])
  })

  test('a text that ended with nothing of the window\'s unsaved asks nothing on the next text', () => {
    const { tell } = serverRecords()
    const text = connection({ synced: true })
    text.connect(false)
    tell(text.provider())
    text.provider().emit('stateless', { payload: JSON.stringify({ ended: true }) })
    text.provider().emit('close', { event: { code: 1000, reason: ENDED_REASON } })
    text.connect(false)
    tell(text.provider())

    expect(text.mine).toEqual([])
  })

  test('a close as moved before the server said where to, or any other close, keeps the text', () => {
    const text = connection({ synced: true })
    text.connect(false)
    text.provider().emit('close', { event: { code: 1000, reason: MOVED_REASON } })
    text.provider().emit('close', { event: { code: 1006 } })

    expect([held.names, held.released, held.kept, text.ended.value]).toEqual([['/component/1#html'], [], [], false])
  })
})

describe('the connection to a field\'s shared text', () => {
  test('sends a window\'s answers about a change from outside to the site\'s server, naming the window for the new version, and waits on the text until the question closes', () => {
    const { connect, provider, waiting, asked } = connection()
    const { tell } = serverRecords()
    connect(false)
    const client = provider().document.clientID
    tell(provider(), records => outsideOf(records).set('replaced', { id: '/component/1 2', html: '<p>Mine</p>', theirs: 'Theirs', asked: [client] }))
    const whileAsked = waiting.value
    asked.at(-1)!.keepMine()
    const afterKeeping = waiting.value
    tell(provider(), records => outsideOf(records).set('replaced', { id: '/component/1 3', html: '<p>Mine</p>', theirs: 'Theirs', asked: [client] }))
    asked.at(-1)!.loadNew()
    const afterLoading = waiting.value
    tell(provider(), records => outsideOf(records).delete('replaced'))

    expect([whileAsked, afterKeeping, afterLoading, waiting.value, provider().sent]).toEqual([false, true, true, false, [JSON.stringify({ keep: '/component/1 2' }), JSON.stringify({ theirs: '/component/1 3', client })]])
  })

  test('tells its saves when the server\'s view names a newer stored version, and not for a claim, and nothing once disconnected', () => {
    const { connect, disconnect, provider, saves } = connection()
    const { tell } = serverRecords()
    const moved = vi.spyOn(saves, 'storedMoved')
    connect(false)
    tell(provider(), records => setLedger(records, at(1), 'server'))
    tell(provider(), records => setLedger(records, at(1, [{ iri: LIVE, version: 1, hash: 'abc' }]), 'server'))
    const claimed = moved.mock.calls.length
    tell(provider(), records => setLedger(records, at(2), 'server'))
    const connected = moved.mock.calls.length
    disconnect()
    tell(provider(), records => setLedger(records, at(3), 'server'))

    expect([claimed, connected, moved.mock.calls.length]).toEqual([1, 2, 2])
  })

  test('a lock heard from the server makes the text read-only until it ends, and a lock found inside the shared text changes nothing', () => {
    vi.useFakeTimers()
    const { connect, provider, held: lock } = connection({ synced: true })
    const { tell } = serverRecords()
    connect(false)
    tell(provider())
    provider().document.getMap('cwa:hold').set('found', { reason: 'deleting', until: Date.now() + 30_000 })
    const found = lock.value
    tell(provider(), (_, states) => setMine(states, { holds: { one: { reason: 'publishing', until: Date.now() + 1000 } } }))
    const heard = lock.value
    vi.advanceTimersByTime(1000)
    vi.useRealTimers()

    expect([found, heard, lock.value]).toEqual([undefined, 'publishing', undefined])
  })

  test('a server message it cannot read leaves its view of the text as it was', () => {
    const { connect, provider, records } = connection({ synced: true })
    const { tell } = serverRecords()
    connect(false)
    tell(provider(), (_, states) => setMine(states, { holds: { one: { reason: 'publishing', until: Date.now() + 30_000 } } }))
    const before = records.value

    ;['{"records":{"waits":"yes","typed":[]}}', '{"records":{"waits":false,"typed":["a"]}}', '{"records":{"waits":false,"typed":[],"held":{"reason":"resting","until":1}}}', '{"records":', '{"records":null}'].forEach(payload => provider().emit('stateless', { payload }))

    expect(records.value).toBe(before)
  })

  test('is refused when the server turns the sign-in away or closes its text as forbidden, as the provider passes that on with only its reason, and not on another close', () => {
    const failed = connection()
    failed.connect(false)
    failed.provider().emit('authenticationFailed')
    const forbidden = connection()
    forbidden.connect(false)
    forbidden.provider().emit('close', { event: { code: 1000, reason: 'Forbidden' } })
    const socket = connection()
    socket.connect(false)
    socket.provider().emit('close', { event: { code: 4403, reason: '' } })
    const closed = connection()
    closed.connect(false)
    closed.provider().emit('close', { event: { code: 1000, reason: 'Unloaded' } })
    const dropped = connection()
    dropped.connect(false)
    dropped.provider().emit('close', { event: { code: 1006 } })

    expect([failed.refused.value, forbidden.refused.value, socket.refused.value, closed.refused.value, dropped.refused.value, failed.calls]).toEqual([true, true, true, false, false, [['failed', 'You can no longer edit this text. Sign in again to go on.']]])
  })

  test('hears the server\'s messages while connected, and nothing once disconnected', () => {
    const text = connection()
    text.connect(false)
    const provider = text.provider()
    provider.emit('stateless', { payload: '{"saved":{"@id":"/component/1"}}' })

    text.disconnect()
    provider.emit('stateless', { payload: '{"saving":true}' })
    provider.emit('authenticationFailed')
    provider.emit('close', { event: { code: 4403 } })
    provider.emit('synced')
    provider.document.getMap('typed').set('a', 1)

    expect([text.heard.mock.calls, text.refused.value, text.builds.length, text.calls, [...provider.listeners.values()].map(listeners => listeners.size), held.released, text.shared.value, text.stopWaiting.mock.calls.length]).toEqual([[['{"saved":{"@id":"/component/1"}}']], false, 0, [['saved']], [1, 0, 0, 0], ['/component/1#html'], undefined, 2])
  })

  test('builds the editor once, when the text is synced and the server\'s view of it has arrived, in either order', () => {
    const { tell } = serverRecords()
    const text = connection()
    text.connect(true)
    tell(text.provider())
    const before = text.builds.length
    text.provider().synced = true
    text.provider().emit('synced')
    text.provider().emit('synced')
    tell(text.provider())
    const synced = connection({ synced: true })
    synced.connect(false)
    const unviewed = synced.builds.length
    tell(synced.provider())

    expect([before, text.builds.length, text.builds[0]![0], text.builds[0]![1], !!text.builds[0]![2], unviewed, synced.builds.map(([, focus, keys]) => [focus, keys])]).toEqual([0, 1, text.shared.value, true, true, 0, [[false, undefined]]])
  })

  test('keys held for an editor still to build are let go when it disconnects first', () => {
    const text = connection()
    text.connect(true)

    text.disconnect()
    text.disconnect()

    expect(text.calls).toEqual([['keys stopped']])
  })

  test('a text it has left never builds the editor', () => {
    const text = connection()
    text.connect(false)
    const first = text.provider()
    text.connect(false)

    first.synced = true
    first.emit('synced')
    serverRecords().tell(first)

    expect([text.builds.length, held.names]).toEqual([0, ['/component/1#html', '/component/1#html']])
  })

  test('the first typing marks the text pending, once, and the server\'s own changes do not', () => {
    const text = connection({ synced: true })
    const { tell } = serverRecords()
    text.connect(false)
    const doc: Y.Doc = text.provider().document
    const remote = new Y.Doc()
    remote.getText('t').insert(0, 'From outside')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), text.provider())
    tell(text.provider(), records => setLedger(records, at(2), 'server'))
    const fromServer = [...text.calls]

    doc.getMap('typed').set('a', 1)
    doc.getMap('typed').set('b', 2)

    expect([fromServer, text.calls]).toEqual([[], [['pending']]])
  })

  test('shows another window\'s typing as pending once the server\'s view names it, but never its own, an outside change or a take-back', () => {
    const text = connection({ synced: true })
    const { tell } = serverRecords()
    text.connect(false)
    const doc: Y.Doc = text.provider().document
    tell(text.provider(), (_, states) => setMine(states, { typed: [doc.clientID] }))
    const remote = new Y.Doc()
    remote.getText('t').insert(0, 'Taken back')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), text.provider())
    const own = [...text.calls]

    tell(text.provider(), (_, states) => setMine(states, { typed: [doc.clientID, doc.clientID + 1] }))

    expect([own, text.calls]).toEqual([[], [['pending']]])
  })

  test('a save still to be answered when it disconnects keeps the text until the server answers it, or 10 seconds', () => {
    vi.useFakeTimers()
    const answered = connection()
    answered.connect(false)
    answered.provider().emit('stateless', { payload: '{"saving":true}' })
    answered.disconnect()
    const before = [...held.released]
    answered.provider().emit('stateless', { payload: '{"failed":500}' })
    const afterAnswer = [...held.released]
    held.released = []
    const silent = connection()
    silent.connect(false)
    silent.provider().emit('stateless', { payload: '{"saving":true}' })
    silent.disconnect()
    vi.advanceTimersByTime(FLUSH_MS - 1)
    const beforeTimeout = [...held.released]
    vi.advanceTimersByTime(1)

    expect([before, afterAnswer, beforeTimeout, held.released, silent.stopWaiting.mock.calls.length]).toEqual([[], ['/component/1#html'], [], ['/component/1#html'], 2])
  })

  test('connected again while a save is still to be answered, hears its answer once and keeps the text', () => {
    const text = connection()
    text.connect(false)
    text.provider().emit('stateless', { payload: '{"saving":true}' })
    text.disconnect()
    text.connect(false)

    text.provider().emit('stateless', { payload: '{"saved":{"@id":"/component/1"}}' })

    expect([text.calls, held.released, !!text.shared.value]).toEqual([[['saving'], ['saved']], ['/component/1#html'], true])
  })

  test('a retry with no text held opens it to ask the server to save once synced, and lets it go after 10 seconds with no answer', () => {
    vi.useFakeTimers()
    const text = connection()
    text.retry()
    const unsynced = [...text.provider().sent]
    text.provider().emit('synced')
    vi.advanceTimersByTime(FLUSH_MS - 1)
    const beforeTimeout = [...held.released]
    vi.advanceTimersByTime(1)

    expect([unsynced, text.provider().sent, beforeTimeout, held.released, text.builds.length]).toEqual([[], [expect.stringMatching(/^{"flush":"[^"]+"}$/)], [], ['/component/1#html'], 0])
  })

  describe('left with typing unsaved', () => {
    function typedThenLeft() {
      vi.useFakeTimers()
      const text = connection({ synced: true })
      text.connect(false)
      text.provider().document.getMap('typed').set('a', 1)
      text.disconnect()
      return text
    }

    test('a failure the server reports offers Retry, the text no longer held, and the failure kept', () => {
      const text = typedThenLeft()
      text.provider().emit('stateless', { payload: '{"failed":0}' })

      expect([text.calls, text.retries.length, held.released, text.answering.value, text.saves.failing.value]).toEqual([[['pending'], ['failed', 'The site\'s server could not save this text (0)']], 1, ['/component/1#html'], undefined, true])
    })

    test('no answer within 10 seconds says the save could not be confirmed, offers Retry, and keeps the failure', () => {
      const text = typedThenLeft()
      vi.advanceTimersByTime(FLUSH_MS - 1)
      const before = [...text.calls]
      vi.advanceTimersByTime(1)

      expect([before, text.calls, text.retries.length, held.released, text.saves.failing.value]).toEqual([[['pending']], [['pending'], ['failed', 'This text\'s save could not be confirmed.']], 1, ['/component/1#html'], true])
    })

    test('a retry that never syncs, with nothing to save, fails nothing once 10 seconds pass', () => {
      vi.useFakeTimers()
      const text = connection()
      text.retry()
      vi.advanceTimersByTime(FLUSH_MS)

      expect([text.calls, text.saves.failing.value]).toEqual([[], false])
    })

    test('Retry once the API is back opens the text, asks for the save, and the saved answer clears the failure and lets the text go', () => {
      const text = typedThenLeft()
      vi.advanceTimersByTime(FLUSH_MS)
      text.retries.at(-1)!()
      const reopened = text.provider()
      const asked = JSON.parse(reopened.sent.at(-1)) as { flush: string }
      reopened.emit('stateless', { payload: JSON.stringify({ saving: true }) })
      reopened.emit('stateless', { payload: JSON.stringify({ flushed: asked.flush, saved: { '@id': '/component/1' } }) })

      expect([held.providers.length, text.calls.slice(2), text.saves.failing.value, held.released, text.answering.value]).toEqual([2, [['saving'], ['saved']], false, ['/component/1#html', '/component/1#html'], undefined])
    })
  })
})

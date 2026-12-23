// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { useConnection } from './connection'
import type { Shared } from './connection'
import { FLUSH_MS, serverSavesFor } from './server-saves'
import { STORED } from './stored'

type Listener = (payload: any) => void

const held = vi.hoisted(() => ({ providers: [] as any[], released: [] as string[], names: [] as string[], synced: false }))
vi.mock('./socket', async () => {
  const { Doc } = await import('yjs')
  return {
    holdSharedText: (name: string) => {
      const listeners = new Map<string, Set<Listener>>()
      const provider = {
        document: new Doc(),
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
      return { provider, release: () => held.released.push(name) }
    },
  }
})

afterEach(() => {
  held.providers = []
  held.released = []
  held.names = []
})

function connection(options: { synced?: boolean } = {}) {
  held.synced = options.synced ?? false
  const calls: unknown[][] = []
  const asked: { keepMine: () => void, loadNew: () => void }[] = []
  const saver = {
    pending: () => calls.push(['pending']),
    saving: () => calls.push(['saving']),
    saved: () => calls.push(['saved']),
    failed: (message: string) => calls.push(['failed', message]),
    conflict: (options: { keepMine: () => void, loadNew: () => void }) => calls.push(['conflict']) && asked.push(options),
    resolved: () => calls.push(['resolved']),
  }
  const saves = serverSavesFor({ iri: () => '/component/1', saver: () => saver, provider: () => undefined, stored: () => undefined, store: () => {}, draftOf: () => undefined, reopen: () => {} })
  const heard = vi.spyOn(saves, 'heard')
  const stopWaiting = vi.spyOn(saves, 'stopWaiting')
  const builds: [Shared, boolean, unknown][] = []
  let bound = false
  const connected = useConnection({
    name: () => '/component/1#html',
    baseURL: '/',
    saver: () => saver,
    saves,
    writer: { writerOf: () => undefined, lastWrite: () => undefined },
    holdKeys: () => ({ stop: () => calls.push(['keys stopped']) }),
    bound: () => bound,
    build: (shared, focus, keys) => {
      bound = true
      builds.push([shared, focus, keys])
    },
  })
  const provider = () => held.providers.at(-1)
  return { ...connected, calls, asked, builds, heard, stopWaiting, provider }
}

describe('the connection to a field\'s shared text', () => {
  test('sends a window\'s answers about a change from outside to the site\'s server, naming the window for the new version, and waits on the text until the question closes', () => {
    const { connect, provider, waiting, asked } = connection()
    connect(false)
    const map = provider().document.getMap('cwa:outside')
    const client = provider().document.clientID
    map.set('replaced', { id: 'l 2', html: '<p>Mine</p>', theirs: 'Theirs', asked: [client] })
    const whileAsked = waiting.value
    asked.at(-1)!.keepMine()
    const afterKeeping = waiting.value
    map.set('replaced', { id: 'l 3', html: '<p>Mine</p>', theirs: 'Theirs', asked: [client] })
    asked.at(-1)!.loadNew()
    const afterLoading = waiting.value
    map.delete('replaced')

    expect([whileAsked, afterKeeping, afterLoading, waiting.value, provider().sent]).toEqual([false, true, true, false, [JSON.stringify({ keep: 'l 2' }), JSON.stringify({ theirs: 'l 3', client })]])
  })

  test('is refused when the server turns the sign-in away or closes the socket as forbidden, and not on another close', () => {
    const failed = connection()
    failed.connect(false)
    failed.provider().emit('authenticationFailed')
    const forbidden = connection()
    forbidden.connect(false)
    forbidden.provider().emit('close', { event: { code: 4403 } })
    const closed = connection()
    closed.connect(false)
    closed.provider().emit('close', { event: { code: 1006 } })

    expect([failed.refused.value, forbidden.refused.value, closed.refused.value, failed.calls]).toEqual([true, true, false, [['failed', 'You can no longer edit this text. Sign in again to go on.']]])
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

    expect([text.heard.mock.calls, text.refused.value, text.builds.length, text.calls, [...provider.listeners.values()].map(listeners => listeners.size), held.released, text.shared.value, text.stopWaiting.mock.calls.length]).toEqual([[['{"saved":{"@id":"/component/1"}}']], false, 0, [['saved']], [0, 0, 0, 0], ['/component/1#html'], undefined, 2])
  })

  test('builds the editor once, on the first sync, or at once when the text is already synced', () => {
    const text = connection()
    text.connect(true)
    const before = text.builds.length
    text.provider().emit('synced')
    text.provider().emit('synced')
    const synced = connection({ synced: true })
    synced.connect(false)

    expect([before, text.builds.length, text.builds[0]![0], text.builds[0]![1], !!text.builds[0]![2], synced.builds.map(([, focus, keys]) => [focus, keys])]).toEqual([0, 1, text.shared.value, true, true, [[false, undefined]]])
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

    first.emit('synced')

    expect([text.builds.length, held.names]).toEqual([0, ['/component/1#html', '/component/1#html']])
  })

  test('the first typing marks the text pending, once, and the server\'s own changes do not', () => {
    const text = connection({ synced: true })
    text.connect(false)
    const doc: Y.Doc = text.provider().document
    const remote = new Y.Doc()
    remote.getMap(STORED).set('@l 2', '<p>Saved</p>')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), text.provider())
    const fromServer = [...text.calls]

    doc.getMap('typed').set('a', 1)
    doc.getMap('typed').set('b', 2)

    expect([fromServer, text.calls]).toEqual([[], [['pending']]])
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
    vi.useRealTimers()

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
    vi.useRealTimers()

    expect([unsynced, text.provider().sent, beforeTimeout, held.released, text.builds.length]).toEqual([[], [expect.stringMatching(/^{"flush":"[^"]+"}$/)], [], ['/component/1#html'], 0])
  })
})

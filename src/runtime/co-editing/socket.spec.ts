import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { freshServer } from '../../../test/utils/session-server'
import type { FakeProvider, SessionServer } from '../../../test/utils/session-server'
import { stubPage } from '../../../test/utils/session-window'
import { closeTabSocket, collaborationUrl, genOf, holdSynced, knownTexts, noteGen, open } from './socket'

vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/session-server')).hocuspocusDouble)

let server: SessionServer

beforeEach(() => {
  vi.useFakeTimers()
  stubPage()
  server = freshServer()
})

afterEach(() => {
  closeTabSocket()
  vi.useRealTimers()
})

const fake = (provider: unknown) => provider as FakeProvider
const ROOM = 'site.test/_api/a#html@0'

describe('the address a tab co-edits at', () => {
  test('is under the site\'s base URL, with or without its slashes', () => {
    expect(['/', '/sub/', '/sub', 'sub/', '/a/b/'].map(base => collaborationUrl({ protocol: 'http:', host: 'site.test' }, base))).toEqual([
      'ws://site.test/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/a/b/_cwa/collaboration',
    ])
  })

  test('is secure when the page is', () => {
    expect(collaborationUrl({ protocol: 'https:', host: 'site.test:8443' }, '/sub/')).toBe('wss://site.test:8443/sub/_cwa/collaboration')
  })
})

describe('the providers a tab opens', () => {
  test('each open is a new session-aware provider with a fresh doc, attached to the tab\'s one socket', () => {
    const one = open('/_api/a#html', ROOM, '/')
    const two = open('/_api/a#html', ROOM, '/')

    expect([one.provider === two.provider, one.provider.document === two.provider.document, fake(one.provider).sessionAwareness, fake(one.provider).attached, fake(one.provider).socket === fake(two.provider).socket, server.sockets.length, server.socket().url]).toEqual([false, false, true, true, true, 1, 'wss://site.test/_cwa/collaboration'])
  })

  test('each provider\'s token names its doc\'s editor ID and the IDs it is given, each once, as they are when it signs in', async () => {
    const ids = [7]
    const opened = open('/_api/a#html', ROOM, '/', () => ids)
    await vi.advanceTimersByTimeAsync(0)
    ids.push(opened.provider.document.clientID, 8)
    server.socket().drop()
    server.socket().back()

    expect(fake(opened.provider).tokens).toEqual([`${opened.provider.document.clientID},7`, `${opened.provider.document.clientID},7,8`])
  })

  test('a provider let go is destroyed, and one an action holds stays until both let it go', async () => {
    const plain = open('/_api/a#html', ROOM, '/')
    const kept = open('/_api/b#html', 'site.test/_api/b#html@0', '/')
    await vi.advanceTimersByTimeAsync(0)
    const hold = holdSynced('/_api/b#html')

    plain.release(false)
    kept.release(false)
    const between = [fake(plain.provider).destroyed, fake(kept.provider).destroyed]
    hold?.release()

    expect([between, fake(kept.provider).destroyed]).toEqual([[true, false], true])
  })

  test('a provider let go at once is destroyed whatever holds it', async () => {
    const opened = open('/_api/a#html', ROOM, '/')
    await vi.advanceTimersByTimeAsync(0)
    holdSynced('/_api/a#html')

    opened.release(true)

    expect(fake(opened.provider).destroyed).toBe(true)
  })

  test('a release given twice lets go once, so another hold keeps the provider', async () => {
    const opened = open('/_api/a#html', ROOM, '/')
    await vi.advanceTimersByTimeAsync(0)
    const hold = opened.hold()
    hold()
    hold()

    const kept = fake(opened.provider).destroyed
    opened.release(false)

    expect([kept, fake(opened.provider).destroyed]).toEqual([false, true])
  })

  test('only a synced provider is held for an action, the newest one', async () => {
    const before = holdSynced('/_api/a#html')
    open('/_api/a#html', ROOM, '/')
    const newest = open('/_api/a#html', ROOM, '/')
    await vi.advanceTimersByTimeAsync(0)

    expect([before, holdSynced('/_api/a#html')?.provider]).toEqual([undefined, newest.provider])
  })

  test('closing the tab\'s socket destroys every provider and the socket, and the next open makes a new socket', () => {
    const opened = open('/_api/a#html', ROOM, '/')
    const first = server.socket()

    closeTabSocket()
    open('/_api/a#html', ROOM, '/')

    expect([fake(opened.provider).destroyed, first.destroyed, server.sockets.length]).toEqual([true, true, 2])
  })
})

describe('the gens a tab knows', () => {
  test('start at 0, are the last one the server named, and name the texts the tab has co-edited', () => {
    const start = genOf('/_api/a#html')
    noteGen('/_api/a#html', 3)
    const raised = genOf('/_api/a#html')
    noteGen('/_api/a#html', 1)
    open('/_api/b#html', 'site.test/_api/b#html@0', '/')

    expect([start, raised, genOf('/_api/a#html'), knownTexts().sort()]).toEqual([0, 3, 1, ['/_api/a#html', '/_api/b#html']])
  })
})

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { freshServer } from '../../../test/utils/session-server'
import type { FakeProvider, SessionServer } from '../../../test/utils/session-server'
import { stubPage } from '../../../test/utils/session-window'
import * as Y from 'yjs'
import { ownChanges } from './own-changes'
import { askEditorId, closeTabSocket, collaborationUrl, genOf, grantOf, holdSynced, JOIN_MS, keepGrant, keepRecord, keepRecordsOf, knownTexts, noteGen, open, takeRecord } from './socket'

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

  test('each provider\'s doc and caret write under the editor ID it was issued, whole at 53 bits, and its token names that ID\'s pair first, then each pair it is given, once each', () => {
    const issued = { clientId: Number.MAX_SAFE_INTEGER, grant: 'g' }
    const opened = open('/_api/a#html', ROOM, '/', issued, () => ['7.h', `${issued.clientId}.g`, '7.h'])

    expect([opened.provider.document.clientID, fake(opened.provider).awareness.clientID, fake(opened.provider).tokens]).toEqual([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, [`${Number.MAX_SAFE_INTEGER}.g,7.h`]])
  })

  test('a provider that signs in again sends the same pairs, though the pairs it is given have changed', async () => {
    const pairs = ['7.h']
    const opened = open('/_api/a#html', ROOM, '/', { clientId: 9, grant: 'g' }, () => pairs)
    await vi.advanceTimersByTimeAsync(0)
    pairs.push('8.i')
    server.socket().drop()
    server.socket().back()

    expect(fake(opened.provider).tokens).toEqual(['9.g,7.h', '9.g,7.h'])
  })

  test('a provider opened with no editor ID names none', () => {
    const opened = open('/_api/a#html', ROOM, '/')

    expect(fake(opened.provider).tokens).toEqual([''])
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

describe('the editor ID a tab asks for before each join', () => {
  const answering = (status: number, body: unknown = {}) => vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: status === 200, status, json: async () => body }))

  test('is asked of the site\'s server under its base URL, as a POST naming the text and gen, with the page\'s cookie and kept by no cache, and is the ID, grant and user it answers', async () => {
    const asked = answering(200, { clientId: Number.MAX_SAFE_INTEGER, grant: 'g', user: '/_/users/ann' })
    vi.stubGlobal('fetch', asked)

    const issued = await askEditorId('/_api/a#html', 3, '/sub/')

    expect([issued, asked.mock.calls]).toEqual([{ clientId: Number.MAX_SAFE_INTEGER, grant: 'g', user: '/_/users/ann' }, [['/sub/_cwa/collaboration/id', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '/_api/a#html', gen: 3 }), credentials: 'same-origin', cache: 'no-store', signal: expect.any(AbortSignal) }]]])
  })

  test('given no answer in 10 s is no ID, to be asked for again', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const timer = new AbortController()
      setTimeout(() => timer.abort(new DOMException('', 'TimeoutError')), ms)
      return timer.signal
    })
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))))
    let answered: unknown = 'waiting'
    void askEditorId('/_api/a#html', 0, '/').then(issued => answered = issued)

    await vi.advanceTimersByTimeAsync(JOIN_MS - 1)
    const before = answered
    await vi.advanceTimersByTimeAsync(1)

    expect([before, answered]).toEqual(['waiting', undefined])
  })

  test.each([401, 403])('answered %s is refused', async (status) => {
    vi.stubGlobal('fetch', answering(status))

    expect(await askEditorId('/_api/a#html', 0, '/')).toBe('refused')
  })

  test.each([
    ['answered 503', answering(503)],
    ['answered with no grant', answering(200, { clientId: 7, user: '/_/users/ann' })],
    ['answered with no user', answering(200, { clientId: 7, grant: 'g' })],
    ['answered with an ID of 0', answering(200, { clientId: 0, grant: 'g', user: '/_/users/ann' })],
    ['answered with an ID past 2^53 - 1', answering(200, { clientId: 2 ** 53, grant: 'g', user: '/_/users/ann' })],
    ['that can\'t reach the server', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))],
  ])('%s is no ID, to be asked for again', async (_, asked) => {
    vi.stubGlobal('fetch', asked)

    expect(await askEditorId('/_api/a#html', 0, '/')).toBeUndefined()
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

  test('still name a text whose providers were all let go, so an action on it still reaches its owner, until the tab signs out', async () => {
    const opened = open('/_api/b#html', 'site.test/_api/b#html@0', '/')
    opened.release(true)
    await vi.advanceTimersByTimeAsync(0)
    const kept = knownTexts()

    closeTabSocket()

    expect([fake(opened.provider).destroyed, kept, knownTexts()]).toEqual([true, ['/_api/b#html'], []])
  })
})

describe('the records of unsaved words a tab keeps', () => {
  test('records kept for one person on one text are taken newest first, each once', () => {
    const record = () => {
      const doc = new Y.Doc()
      return { doc, own: ownChanges(doc, () => false) }
    }
    const [older, newer] = [record(), record()]
    keepRecord('/_api/users/ann', '/_api/a#html', older)
    keepRecord('/_api/users/ann', '/_api/a#html', newer)

    expect([takeRecord('/_api/users/ann', '/_api/a#html'), takeRecord('/_api/users/ann', '/_api/a#html'), takeRecord('/_api/users/ann', '/_api/a#html')]).toEqual([newer, older, undefined])
  })
})

describe('the grants a tab keeps', () => {
  test('a grant is kept for the person it was issued to only, until a session joins as someone else', () => {
    keepGrant('/_api/users/ann', 7, '7.ann')
    const kept = [grantOf('/_api/users/ann', 7), grantOf('/_api/users/bob', 7)]
    keepRecordsOf('/_api/users/ann')
    const stays = grantOf('/_api/users/ann', 7)
    keepRecordsOf('/_api/users/bob')

    expect([kept, stays, grantOf('/_api/users/ann', 7)]).toEqual([['7.ann', undefined], '7.ann', undefined])
  })

  test('a grant goes when the tab signs out', () => {
    keepGrant('/_api/users/ann', 7, '7.ann')
    closeTabSocket()

    expect(grantOf('/_api/users/ann', 7)).toBeUndefined()
  })
})

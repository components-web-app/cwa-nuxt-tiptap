import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { freshServer } from '../../../test/utils/session-server'
import type { SessionServer } from '../../../test/utils/session-server'
import { ANN, BOB, LIVE, room, sessionWindow, stubPage, TEXT, typeInto } from '../../../test/utils/session-window'
import type { SessionWindow } from '../../../test/utils/session-window'
import { D, H, P, peer } from '../../../test/utils/y-peers'
import type { Node } from '@tiptap/pm/model'
import { minus } from './delete-sets'
import { encodeMessage } from './protocol'
import { TRY_AGAIN_REASON, UNAPPLIED_REASON } from './shared-text'
import { closeTabSocket, holdSynced } from './socket'
import { COVER_MS, HELLO_MS, JOIN_MS, LOCK_EXPIRES_MS, REFUSED_MESSAGE, UNREACHABLE_MESSAGE } from './text-session'
import { wrapperFor } from './wrap'
import type { Action } from './wrap'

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

const sent = (window: SessionWindow, type: string) => server.heardFrom(window.provider()).filter(message => message.type === type)

const pairFor = (id: number) => `${id}.1800000000000.g${id}`

function writersOf(doc: Y.Doc, words: string) {
  const shown = (struct: Y.Item | Y.GC) => struct instanceof Y.Item && !struct.deleted && struct.content instanceof Y.ContentString && struct.content.str.includes(words)
  return [...doc.store.clients.entries()].filter(([, structs]) => structs.some(shown)).map(([client]) => client)
}

async function startedHere(window: SessionWindow, name: 'publish' | 'delete' | 'restore') {
  const actions: Record<typeof name, Action> = {
    publish: { name: 'publish', iri: LIVE, targetIri: LIVE },
    delete: { name: 'delete', iri: LIVE, targetIri: LIVE, recoverable: false },
    restore: { name: 'restore', iri: LIVE, targetIri: LIVE, from: 'history' },
  }
  void wrapperFor(iri => iri, '/')(actions[name], async () => {}).catch(() => {})
  await window.settle()
  return (sent(window, 'start').at(-1) as { opId: string }).opId
}

async function rejoinedUnder(window: SessionWindow, opId: string) {
  server.answer.holdJoins = true
  server.socket().drop()
  server.socket().back()
  await window.settle()
  server.tell(room(), { type: 'lock', opId, until: Date.now() + 5000 })
  server.answer.holdJoins = false
  server.releaseJoins()
  await window.settle()
}

async function savedAndLocked(window: SessionWindow, opId = 'op-1') {
  const prior = server.save(room())
  server.lock(room(), opId)
  await window.settle()
  return prior
}

describe('joining a text', () => {
  test('a window joins its text\'s room on the tab\'s one socket, session-aware, with a fresh doc, and builds once synced', async () => {
    const window = await sessionWindow()
    const join = window.join()

    expect([join.name, window.provider().name, window.provider().sessionAwareness, join.sessionId === window.provider().sessionId, join.doc === window.provider().document, join.provider.awareness === window.provider().awareness, window.builds.length, window.text(), server.sockets.length]).toEqual([room(), room(), true, true, true, true, 1, 'Hello', 1])
  })

  test('connect while joined does nothing', async () => {
    const window = await sessionWindow()
    const join = window.join()

    window.session.connect()
    await window.settle()

    expect([window.join() === join, server.open()]).toEqual([true, [room()]])
  })

  test('each join says hello once synced', async () => {
    const window = await sessionWindow()

    expect(sent(window, 'hello')).toEqual([{ type: 'hello' }])
  })

  test('a rejoin\'s hello names the ops the window last saw, so the server sends the records of later ops alone', async () => {
    const window = await sessionWindow()
    server.opAway(room(), server.save(room()))
    server.opAway(room(), server.save(room()))
    server.tell(room(), server.helloOf(server.room(room())))
    await window.settle()
    server.socket().drop()
    server.socket().back()
    await window.settle(2 * JOIN_MS)

    expect(server.heard(room()).filter(message => message.type === 'hello')).toEqual([{ type: 'hello' }, { type: 'hello', after: 2 }])
  })

  test('a text edited alone joins nothing, and joins fresh once it is no longer alone', async () => {
    const window = await sessionWindow({ alone: true })
    const before = [window.session.joined.value, server.open()]

    window.alone.value = false
    await window.settle()

    expect([before, server.open(), window.builds.length]).toEqual([[undefined, []], [room()], 1])
  })

  test('8: turning alone ends the join and lets the room go, and turning back joins fresh with no message for its old words', async () => {
    const window = await sessionWindow()
    const first = window.join()
    window.type('mine ')
    server.raw(window.provider(), JSON.stringify({ saved: { '@id': '/component/1' } }))
    window.alone.value = true
    await window.settle()
    const away = [first.ended, window.session.joined.value, server.open()]

    window.alone.value = false
    await window.settle()

    expect([away, window.join() !== first, window.session.conflict.value, window.builds.length]).toEqual([[true, undefined, []], true, undefined, 2])
  })

  test('a new name ends the join and joins that text fresh', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    window.name.value = '/component/2#html'
    await window.settle()

    expect([server.open(), window.session.conflict.value, window.builds.length]).toEqual([[room(), room(0, '/component/2#html')], undefined, 2])
  })

  test('disconnect ends the join and lets the room go, with no rejoin', async () => {
    const window = await sessionWindow()
    const join = window.join()
    const provider = window.provider()

    window.session.disconnect()
    await window.settle(60_000)

    expect([join.ended, provider.destroyed, window.session.joined.value, server.open()]).toEqual([true, true, undefined, []])
  })
})

describe('the join deadline', () => {
  test('a join with no answer in 10 s asks again, and syncs then', async () => {
    server.answer.dropJoins = 1
    const window = await sessionWindow()
    await window.settle(JOIN_MS - 1)
    const before = [window.builds.length, window.provider().joins]

    await window.settle(1)

    expect([before, [window.builds.length, window.provider().joins], window.calls.filter(([call]) => call === 'failed')]).toEqual([[0, 1], [1, 2], []])
  })

  test('a join still not synced after two tries says the server can\'t be reached, and builds nothing', async () => {
    server.answer.dropJoins = 2
    const window = await sessionWindow()
    await window.settle(2 * JOIN_MS - 1)
    const before = window.session.unreachable.value

    await window.settle(1)

    expect([before, window.session.unreachable.value, window.calls.filter(([call]) => call === 'failed'), window.builds.length]).toEqual([false, true, [['failed', UNREACHABLE_MESSAGE]], 0])
  })

  test('a join that syncs late after the message clears it', async () => {
    server.answer.holdJoins = true
    const window = await sessionWindow()
    await window.settle(2 * JOIN_MS)

    server.releaseJoins()
    await window.settle()

    expect([window.session.unreachable.value, window.failure(), window.builds.length]).toEqual([false, undefined, 1])
  })

  test('a rejoin that can\'t reach the server while words wait clears the message once it does, and stays pending without showing saved first', async () => {
    const window = await sessionWindow()
    window.type('waiting ')
    await window.settle()
    server.issuing.answers.push(...Array(6).fill(503))
    server.socket().drop()
    server.socket().back()
    await window.settle(2 * JOIN_MS)
    const shown = window.failure()

    await window.settle(60_000)

    expect([shown, window.session.unreachable.value, window.failure(), window.calls.slice(window.calls.findLastIndex(([call]) => call === 'failed') + 1)]).toEqual([UNREACHABLE_MESSAGE, false, undefined, [['pending']]])
  })

  test('a join that syncs in time joins once, with no loader', async () => {
    const window = await sessionWindow()

    await window.settle(3 * JOIN_MS)

    expect([window.provider().joins, window.builds.length, window.session.unreachable.value, window.session.ladder.value]).toEqual([1, 1, false, undefined])
  })

  test('a join while the tab\'s socket is down never counts toward the deadline', async () => {
    await sessionWindow({ text: '/component/2#html' })
    server.socket().drop()
    const window = await sessionWindow({ connect: false })
    window.session.connect()
    await window.settle(3 * JOIN_MS)

    expect([window.session.unreachable.value, window.session.ladder.value, window.builds.length]).toEqual([false, undefined, 0])
  })
})

describe('a dropped socket', () => {
  test('ends the join inside the socket\'s disconnect, destroying its provider before any reconnect, and joins again with a fresh doc and session', async () => {
    const window = await sessionWindow()
    const first = window.join()
    const provider = window.provider()
    let destroyedInDisconnect: boolean | undefined
    server.socket().on('disconnect', () => destroyedInDisconnect = provider.destroyed)

    server.socket().drop()
    const during = [first.ended, provider.destroyed, destroyedInDisconnect]
    server.socket().back()
    await window.settle()

    expect([during, window.join() !== first, window.join().doc !== first.doc, window.join().sessionId !== first.sessionId, window.builds.length]).toEqual([[true, true, true], true, true, true, 2])
  })

  test('a join an action holds open is still destroyed at once on a drop', async () => {
    const window = await sessionWindow()
    const provider = window.provider()
    const held = holdSynced(TEXT)

    server.socket().drop()
    const destroyed = provider.destroyed
    held?.release()

    expect([!!held, destroyed]).toEqual([true, true])
  })

  test('opens the next join only once the socket is back, so the socket\'s own retry delays stand', async () => {
    const window = await sessionWindow()

    server.socket().drop()
    await window.settle(5000)
    const down = [server.open(), window.session.joined.value]
    server.socket().back()
    await window.settle()

    expect([down, server.open()]).toEqual([[[], undefined], [room()]])
  })

  test('typing queued while the socket was down never reaches the room from the old session', async () => {
    const window = await sessionWindow()
    const old = window.provider()
    server.socket().status = 'disconnected'
    window.type('queued ')
    server.socket().drop()
    server.state.lost = 0

    server.socket().back()
    await window.settle()

    expect([server.state.lost, old.destroyed]).toEqual([1, true])
  })

  test('28: a window that drops with no op meanwhile keeps its unsaved words, merged, with no message', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    server.typeElsewhere(room(), ' theirs', 5)

    server.socket().back()
    await window.settle()

    expect([server.text(room()), window.text(), window.session.conflict.value, window.builds.length]).toEqual(['offline Hello theirs', 'offline Hello theirs', undefined, 2])
  })

  test('28: merged words count as the window\'s own, so a drop before they reach the server still keeps them', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('one ')
    const hello = server.answer.hello
    server.answer.hello = (shared) => {
      server.answer.hello = hello
      server.socket().status = 'disconnected'
      return hello(shared)
    }
    server.socket().back()
    await window.settle()
    const merged = [window.text(), server.text(room())]
    server.socket().drop()

    server.socket().back()
    await window.settle()

    expect([merged, window.session.conflict.value, server.text(room())]).toEqual([['one Hello', 'Hello'], undefined, 'one Hello'])
  })

  test('29: a window that drops while an op runs shows its words on rejoin, with the notice', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    server.state.notice = 'Restored by Ann'
    server.opAway(room(), prior, () => server.set(room(), 'Restored'))

    server.socket().back()
    await window.settle()

    expect([window.session.conflict.value, window.calls.filter(([call]) => call === 'conflict'), window.text(), window.session.notice.value]).toEqual([{ text: 'mine Hello', notice: 'Restored by Ann' }, [['conflict', 'mine Hello']], 'Restored', 'Restored by Ann'])
  })

  test('29: a window with nothing unsaved that drops while an op runs gets just the notice', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    server.state.ops++
    server.state.notice = 'Restored by Ann'
    server.set(room(), 'Restored')

    server.socket().back()
    await window.settle()

    expect([window.session.conflict.value, window.session.notice.value, window.text()]).toEqual([undefined, 'Restored by Ann', 'Restored'])
  })

  test('29: a window with nothing unsaved that drops while its own tab\'s Publish runs gets no notice of it on rejoin', async () => {
    const window = await sessionWindow()
    const opId = await startedHere(window, 'publish')
    server.lock(room(), opId)
    await window.settle()
    server.socket().drop()
    Object.assign(server.state, { notice: 'Published by Ann', noticeOp: opId })

    server.socket().back()
    await window.settle()

    expect([window.session.conflict.value, window.session.notice.value]).toEqual([undefined, undefined])
  })

  test('29: a window that drops while its own tab\'s Restore runs shows its words on rejoin, without the notice', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    const opId = await startedHere(window, 'restore')
    server.socket().drop()
    Object.assign(server.state, { notice: 'Restored by Ann', noticeOp: opId })
    server.opAway(room(), prior, () => server.set(room(), 'Restored'))

    server.socket().back()
    await window.settle()

    expect([window.session.conflict.value, window.text(), window.session.notice.value]).toEqual([{ text: 'mine Hello' }, 'Restored', undefined])
  })

  test('29: a window that drops while someone else\'s op runs gets its notice, though its own tab started an op before', async () => {
    const window = await sessionWindow()
    const opId = await startedHere(window, 'publish')
    server.lock(room(), opId)
    server.unlock(room(), { opId, saved: server.save(room()) })
    await window.settle()
    server.socket().drop()
    server.state.ops++
    Object.assign(server.state, { notice: 'Restored by Ann', noticeOp: 'op-other' })

    server.socket().back()
    await window.settle()

    expect(window.session.notice.value).toBe('Restored by Ann')
  })

  test('30: a rejoin never merges a stale copy of others\' words the room no longer has', async () => {
    const window = await sessionWindow()
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(window.doc()))
    typeInto(other, 'cut ')
    server.socket().drop()
    Y.applyUpdate(window.doc(), Y.encodeStateAsUpdate(other, Y.encodeStateVector(window.doc())), 'peer')
    window.type('mine ')

    server.socket().back()
    await window.settle()

    expect([server.text(room()), window.session.conflict.value?.text]).toEqual(['Hello', 'mine cut Hello'])
  })

  test('31: a new owner while the window was away, at the gen and op count it last saw, takes its unsaved words with no message', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    server.state.term++

    server.socket().back()
    await window.settle()

    expect([window.session.conflict.value, server.text(room())]).toEqual([undefined, 'mine Hello'])
  })

  test('32: with no answer from the owner in 2 s it counts as changed', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    server.answer.hello = () => undefined

    server.socket().back()
    await window.settle(HELLO_MS - 1)
    const waiting = [window.builds.length, window.session.conflict.value]
    await window.settle(1)

    expect([waiting, window.builds.length, window.session.conflict.value?.text]).toEqual([[1, undefined], 2, 'mine Hello'])
  })

  test('a rejoin decided without a hello, whose own typing the fresh doc lacks, offers Keep mine, which puts that typing in once the owner greets it', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle(HELLO_MS)
    const shown = window.session.conflict.value

    await window.session.keepMine()
    server.answer.hello = hello
    await window.settle(2 * JOIN_MS)

    expect([shown, window.session.conflict.value, server.text(room()), window.text()]).toEqual([{ text: 'mine Hello' }, undefined, 'mine Hello', 'mine Hello'])
  })

  test('a save heard while a rejoin waits for the owner is no base for its words: unsaved words an op removed while the window was away still show', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    server.state.ops++
    server.set(room(), 'Hello')
    const saved = server.save(room())
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle()

    server.tell(room(), { type: 'saved', base: saved })
    await window.settle()
    server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: saved })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Hello', 'mine Hello'])
  })

  test.each([
    ['erased', (line: Y.XmlText) => line.delete(0, 5)],
    ['moved down with an Enter', (line: Y.XmlText) => {
      line.delete(0, 5)
      line.insert(0, 'mine\n')
    }],
  ])('unsaved words someone else %s while the window was away, with no op since, are never put back by a Keep mine', async (_, change) => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    const other = server.typeElsewhere(room(), '')
    change(((other.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText))
    Y.applyUpdate(server.room(room()).owner.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(server.room(room()).owner.doc)), 'elsewhere')
    const after = server.text(room())
    server.state.base = server.save(room())
    server.socket().back()
    await window.settle(HELLO_MS)
    const shown = window.session.conflict.value
    shown && !shown.keepless && await window.session.keepMine()
    await window.settle()

    expect([shown?.keepless ?? !shown, window.text(), server.text(room())]).toEqual([true, after, after])
  })

  test.each([
    ['erased', (line: Y.XmlText) => line.delete(0, 5)],
    ['moved down with an Enter', (line: Y.XmlText) => {
      line.delete(0, 5)
      line.insert(0, 'mine\n')
    }],
  ])('unsaved words someone else %s while the window was away, with an op run in the same gap, are never put back by a Keep mine', async (_, change) => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    const other = server.typeElsewhere(room(), '')
    change(((other.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText))
    Y.applyUpdate(server.room(room()).owner.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(server.room(room()).owner.doc)), 'elsewhere')
    server.opAway(room(), prior)
    const after = server.text(room())
    server.socket().back()
    await window.settle(HELLO_MS)
    const shown = window.session.conflict.value
    shown && !shown.keepless && await window.session.keepMine()
    await window.settle()

    expect([shown?.keepless ?? !shown, window.text(), server.text(room())]).toEqual([true, after, after])
  })

  test('unsaved words an op removed while the window was away are shown with Keep mine, which puts them back, when the hello records every op since', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    server.opAway(room(), server.save(room()))
    server.socket().back()
    await window.settle(HELLO_MS)
    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room())]).toEqual([{ text: 'mine Hello' }, 'mine Hello'])
  })

  test('unsaved words gone from the text while the window was away are shown with Copy and Use theirs only, beside typing that never reached the server, when the hello doesn\'t record every op since', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    window.type('more ')
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    server.opAway(room(), server.save(room()))
    server.state.ran.shift()
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([{ text: 'more mine Hello', keepless: true }, 'Hello'])
  })

  test('a rejoin with nothing of its own builds at once, without waiting for the owner', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    server.answer.hello = () => undefined

    server.socket().back()
    await window.settle()

    expect([window.builds.length, window.session.conflict.value]).toEqual([2, undefined])
  })

  test('typing into the old doc while the rejoin waits is kept in what it decides', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('one ')
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle()

    window.type('two ')
    await window.settle(HELLO_MS)

    expect(window.session.conflict.value?.text).toBe('two one Hello')
  })
})

describe('a hello after an op the window never heard the end of', () => {
  const shown = (window: SessionWindow) => window.calls.filter(([call]) => call === 'conflict').map(([, text]) => (text as { text?: string } | undefined)?.text ?? text)

  async function typedThenRemoved() {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    return { window, saved: server.save(room()) }
  }

  const hello = (base: Uint8Array) => server.tell(room(), { ...server.helloOf(server.room(room())), base })

  test.each([
    ['erased', (line: Y.XmlText) => line.delete(0, 5)],
    ['moved down with an Enter', (line: Y.XmlText) => {
      line.delete(0, 5)
      line.insert(0, 'mine\n')
    }],
  ])('unsaved words someone else %s while an op ran whose unlock the window never heard are never put back by a Keep mine', async (_, change) => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    const other = server.typeElsewhere(room(), '')
    change(((other.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText))
    Y.applyUpdate(server.room(room()).owner.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(server.room(room()).owner.doc)), 'elsewhere')
    await window.settle()
    server.opAway(room(), prior)
    const after = server.text(room())

    hello(server.save(room()))
    await window.settle()
    const conflict = window.session.conflict.value
    conflict && !conflict.keepless && await window.session.keepMine()
    await window.settle()

    expect([conflict?.keepless ?? !conflict, window.text(), server.text(room())]).toEqual([true, after, after])
  })

  test('unsaved words an op removed, after a hello heard under its lock and with its unlock lost, are shown with Keep mine by the next hello, as that op still ran when the first came', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    hello(prior)
    await window.settle()
    server.ranAway(room(), prior, () => server.set(room(), 'Hello'))
    await window.settle()

    hello(server.save(room()))
    await window.settle()

    expect([window.text(), window.session.conflict.value]).toEqual(['Hello', { text: 'mine Hello' }])
  })

  test('a hello with a lower count than the window saw reads nothing from its range, shows no notice and leaves the count it saw, so a hello with that count shows nothing either', async () => {
    const window = await sessionWindow()
    const saved = await savedAndLocked(window)
    server.unlock(room(), { saved, changed: false })
    await window.settle()
    window.type('mine ')
    await window.settle()
    const stale = { ...server.helloOf(server.room(room())), ops: 0, notice: 'Published by Bob' }
    server.state.notice = 'Published by Bob'

    server.tell(room(), stale)
    await window.settle()
    const after = [window.session.conflict.value, window.session.notice.value]
    server.tell(room(), server.helloOf(server.room(room())))
    await window.settle()

    expect([after, window.session.conflict.value, window.session.notice.value]).toEqual([[undefined, undefined], undefined, undefined])
  })

  test('unsaved words an op removed stay keepable for a window that rejoined under its lock and heard its unlock after the hello, and its next rejoin shows neither them nor the op\'s notice again', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    await rejoinedUnder(window, 'op-1')
    server.set(room(), 'Hello')
    server.state.notice = 'Restored by Bob'
    server.unlock(room(), { saved: prior, notice: 'Restored by Bob' })
    await window.settle()
    const first = window.session.conflict.value
    window.session.useTheirs()
    await window.settle()
    window.session.notice.value = undefined

    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([first, window.session.conflict.value, window.session.notice.value]).toEqual([{ text: 'mine Hello' }, undefined, undefined])
  })

  test('unsaved words an op whose unlock the window never heard removed are shown with Keep mine, which puts them back, when the hello records every op since', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    await window.settle()

    hello(server.save(room()))
    await window.settle()
    const conflict = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()

    expect([conflict, server.text(room())]).toEqual([{ text: 'mine Hello' }, 'mine Hello'])
  })

  test('unsaved words an op whose unlock the window never heard removed are shown with Copy and Use theirs only when the hello doesn\'t record every op since', async () => {
    const { window, saved } = await typedThenRemoved()
    await window.settle()
    server.state.ran = []

    hello(saved)
    await window.settle()

    expect(window.session.conflict.value).toEqual({ text: 'mine Hello', keepless: true })
  })

  test('a window whose unsaved words an op it never heard the end of removed is shown them when the next owner\'s hello says that op ran', async () => {
    const { window, saved } = await typedThenRemoved()
    await window.settle()

    hello(saved)
    await window.settle()

    expect([window.text(), shown(window)]).toEqual(['Hello', ['mine Hello']])
  })

  test('a hello that comes before the op\'s edit reaches the window shows the words once, and the edit then shows nothing more', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.hold(window.provider())
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    const saved = server.save(room())

    hello(saved)
    await window.settle()
    const before = [window.text(), shown(window)]
    server.release(window.provider())
    await window.settle()

    expect([before, window.text(), shown(window)]).toEqual([['mine Hello', ['mine Hello']], 'Hello', ['mine Hello']])
  })

  test('the op\'s unlock that comes after the hello showed its words shows nothing more', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.opAway(room(), before, () => server.set(room(), 'Hello'))
    await window.settle()
    hello(server.save(room()))
    await window.settle()
    await window.session.useTheirs()

    server.unlock(room(), { saved: before, prior })
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('the op\'s unlock heard during a later lock, after the hello showed its words, shows nothing more', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.opAway(room(), before, () => server.set(room(), 'Hello'))
    await window.settle()
    hello(server.save(room()))
    await window.settle()
    await window.session.useTheirs()

    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'op-1', saved: before, prior })
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved: server.save(room()) })
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('a hello after the op\'s unlock, heard with no lock, showed its words shows nothing more', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.opAway(room(), before, () => server.set(room(), 'Hello'))
    await window.settle()
    server.unlock(room(), { saved: before, prior })
    await window.settle()
    await window.session.useTheirs()

    hello(server.save(room()))
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('a hello after the op\'s unlock, heard under its lock, showed its words shows nothing more', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.lock(room())
    await window.settle()
    server.set(room(), 'Hello')
    server.unlock(room(), { saved: before, prior })
    await window.settle()
    await window.session.useTheirs()

    server.state.ops++
    hello(server.save(room()))
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('a hello while a newer op holds the window shows the words the missed op removed once, and that newer op\'s unlock shows nothing more', async () => {
    const { window, saved } = await typedThenRemoved()
    await window.settle()
    server.lock(room(), 'op-2')
    await window.settle()

    hello(saved)
    await window.settle()
    const during = shown(window)
    await window.session.useTheirs()
    server.unlock(room(), { opId: 'op-2', saved })
    await window.settle()

    expect([during, shown(window), window.session.locked.value]).toEqual([['mine Hello'], ['mine Hello'], false])
  })

  test('a hello under the op\'s own lock, after its save, shows the words once, and that op\'s unlock shows nothing more', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.lock(room())
    await window.settle()
    server.ranAway(room(), before, () => server.set(room(), 'Hello'))
    await window.settle()
    hello(server.save(room()))
    await window.settle()
    await window.session.useTheirs()

    server.unlock(room(), { saved: before, prior })
    await window.settle()

    expect([shown(window), window.session.conflict.value, window.session.locked.value]).toEqual([['mine Hello'], undefined, false])
  })

  test('words that reached the owner after an op\'s first save, and that its edit removed, are shown', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    const cut = server.save(room())
    window.type('more ')
    await window.settle()
    const prior = server.save(room())
    server.opAway(room(), cut, () => server.set(room(), 'Hello'))

    server.unlock(room(), { saved: cut, prior })
    await window.settle()

    expect(shown(window)).toEqual(['more mine Hello'])
  })

  test('words the window erased itself before the op are never shown', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    ;((window.doc().getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 5)
    await window.settle()
    server.state.ops++
    server.set(room(), 'Hello')
    await window.settle()

    hello(server.save(room()))
    await window.settle()

    expect(shown(window)).toEqual([])
  })

  test('words a save the window heard held, that the op then removed, are never shown', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    await window.settle()
    server.state.ops++
    server.set(room(), 'Hello')
    await window.settle()

    hello(server.save(room()))
    await window.settle()

    expect(shown(window)).toEqual([])
  })

  test('a hello with the op count it already saw judges nothing', async () => {
    const { window, saved } = await typedThenRemoved()
    server.state.ops--
    await window.settle()

    hello(saved)
    await window.settle()

    expect(shown(window)).toEqual([])
  })

  test('a hello for another gen judges nothing', async () => {
    const { window, saved } = await typedThenRemoved()
    await window.settle()

    server.tell(room(), { type: 'hello', gen: server.state.gen + 1, ops: server.state.ops, base: saved })
    await window.settle()

    expect(shown(window)).toEqual([])
  })

  test('words a hello showed are never shown again by that op\'s unlock heard on the next join', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.opAway(room(), before, () => server.set(room(), 'Hello'))
    await window.settle()
    hello(server.save(room()))
    await window.settle()
    await window.session.useTheirs()
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)

    server.unlock(room(), { saved: before, prior })
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('words a rejoin showed are never shown again by a later hello for the op that removed them', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    server.socket().back()
    await window.settle(HELLO_MS)
    await window.session.useTheirs()

    server.state.ops++
    hello(server.save(room()))
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('words a rejoin showed for an op it heard the unlock of while waiting are never shown again by a later hello', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.socket().drop()
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle()
    server.state.ops++
    server.set(room(), 'Hello')
    server.unlock(room(), { saved: before, prior })
    await window.settle(HELLO_MS)
    await window.session.useTheirs()

    server.state.ops++
    hello(server.save(room()))
    await window.settle()

    expect([shown(window), window.session.conflict.value]).toEqual([['mine Hello'], undefined])
  })

  test('an op a hello came too early to judge, as a join during the op, still shows the words it removed at its unlock', async () => {
    const window = await sessionWindow()
    const before = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)
    server.lock(room())
    server.state.ops--
    await window.settle()

    server.set(room(), 'Hello')
    server.unlock(room(), { saved: before, prior })
    await window.settle()

    expect(shown(window)).toEqual(['mine Hello'])
  })

  test('a rejoin during an op whose unlock never comes shows the words it removed once, when the lock expires and the window rejoins', async () => {
    const window = await sessionWindow()
    server.state.base = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)
    server.lock(room())
    server.state.ops--
    await window.settle()

    server.ranAway(room(), server.state.base!, () => server.set(room(), 'Hello'))
    await window.settle(LOCK_EXPIRES_MS)
    await window.settle(HELLO_MS)
    await window.settle(HELLO_MS)

    expect([window.text(), shown(window)]).toEqual(['Hello', ['mine Hello']])
  })

  test('a window built with no hello, whose late hello comes during an op with its count and the save before it, shows its words with Copy and Use theirs only, and once the lock expires with no unlock the words that op removed with Keep mine once', async () => {
    const window = await sessionWindow()
    server.state.base = server.save(room())
    window.type('mine ')
    await window.settle()
    const answer = server.answer.hello
    server.socket().drop()
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle(HELLO_MS)
    await window.settle()
    server.lock(room())
    await window.settle()
    hello(server.state.base)
    await window.settle()

    server.ranAway(room(), server.state.base!, () => server.set(room(), 'Hello'))
    server.answer.hello = answer
    await window.settle(LOCK_EXPIRES_MS)
    await window.settle(HELLO_MS)
    await window.settle(HELLO_MS)
    const first = window.session.conflict.value
    window.session.useTheirs()
    await window.settle()

    expect([window.text(), first, shown(window), window.session.conflict.value]).toEqual(['Hello', { text: 'mine Hello', keepless: true }, ['mine Hello'], { text: 'mine Hello' }])
  })

  test('words typed again after the message are new, so a later op that removes them shows them again', async () => {
    const { window, saved } = await typedThenRemoved()
    await window.settle()
    hello(saved)
    await window.settle()
    await window.session.useTheirs()
    window.type('mine ')
    await window.settle()

    server.opAway(room(), saved, () => server.set(room(), 'Hello'))
    hello(server.save(room()))
    await window.settle()

    expect(shown(window)).toEqual(['mine Hello', 'mine Hello'])
  })
})

describe('the owner\'s hello', () => {
  test('a join with nothing unsaved builds at once but holds typing, past 2 s, until the owner\'s hello comes', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    window.type('early ')
    await window.settle(HELLO_MS + 1)
    const waiting = [window.builds.length, window.input.locked, window.text()]

    server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) })
    await window.settle()

    expect([waiting, window.input.locked, window.text()]).toEqual([[1, true, 'Hello'], false, 'early Hello'])
  })

  test('a rejoin with nothing of its own holds typing until the owner\'s hello for the new join', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle(HELLO_MS)
    window.type('early ')
    const waiting = [window.builds.length, window.input.locked]

    server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) })
    await window.settle()

    expect([waiting, window.input.locked, window.text()]).toEqual([[2, true], false, 'early Hello'])
  })

  test('an op that locks and unlocks while the hello is awaited leaves typing held until the hello', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    window.type('early ')
    const prior = await savedAndLocked(window)
    server.unlock(room(), { saved: prior })
    await window.settle()
    const unlocked = [window.input.locked, window.text()]

    server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) })
    await window.settle()

    expect([unlocked, window.input.locked, window.text()]).toEqual([[true, 'Hello'], false, 'early Hello'])
  })

  test('an op that locks while the hello is awaited doesn\'t lock the editor again, so the keys held since the join stay held', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    window.type('early ')
    await savedAndLocked(window)

    expect(window.ports.lockInput).toHaveBeenCalledTimes(1)
  })

  test('a hello that comes while an op holds the text leaves typing held until the op unlocks', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    window.type('early ')
    const prior = await savedAndLocked(window)
    server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) })
    await window.settle()
    const greeted = [window.input.locked, window.text()]

    server.unlock(room(), { saved: prior })
    await window.settle()

    expect([greeted, window.input.locked, window.text()]).toEqual([[true, 'Hello'], false, 'early Hello'])
  })

  test('a rejoin that can\'t reach the server while its conflict message is up leaves that message up, Keep mine still working from it, and never marks the field saved once it does', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle()
    const from = window.calls.length
    server.issuing.answers.push(...Array(6).fill(503))
    server.socket().drop()
    server.socket().back()
    await window.settle(2 * JOIN_MS)
    const shown = window.session.unreachable.value

    await window.settle(60_000)

    const popover = window.popover()
    const heard = window.calls.slice(from).filter(([call]) => ['failed', 'saved', 'resolved'].includes(call as string))
    await popover?.keepMine()
    await window.settle()

    expect([shown, popover?.value, heard, window.session.conflict.value, server.text(room())]).toEqual([true, 'mine Hello', [], undefined, 'mine Hello'])
  })

  test('a window whose server can\'t be reached through a late hello, a conflict and an outage of its IDs has that message cleared once it is reached', async () => {
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    await window.settle(2 * JOIN_MS)
    const shown = window.failure()
    server.answer.hello = hello
    server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) })
    await window.settle()
    window.type('mine ')
    await window.settle()
    server.close(window.provider(), UNAPPLIED_REASON)
    server.issuing.answers.push(...Array(6).fill(503))

    await window.settle(60_000)

    expect([shown, !!window.session.conflict.value, window.session.unreachable.value, window.failure()]).toEqual([UNREACHABLE_MESSAGE, true, false, undefined])
  })

  test('a window whose IDs couldn\'t be had and are then refused shows the refusal with no saved before it', async () => {
    server.issuing.answers.push(...Array(6).fill(503), 403)
    const window = await sessionWindow()
    await window.settle(2 * JOIN_MS)
    const shown = window.failure()
    const from = window.calls.length

    await window.settle(60_000)

    expect([shown, window.session.refused.value, window.session.unreachable.value, window.failure(), window.calls.slice(from).filter(([call]) => call === 'saved')]).toEqual([UNREACHABLE_MESSAGE, true, false, REFUSED_MESSAGE, []])
  })

  const greet = () => server.tell(room(), { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) })

  test('a join\'s wait for its hello says it holds the text only once it has lasted 2 s, until the hello comes', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    await window.settle(HELLO_MS - 1)
    const early = window.session.awaiting.value
    await window.settle(1)
    const late = window.session.awaiting.value

    greet()
    await window.settle()

    expect([early, late, window.session.awaiting.value]).toEqual([false, true, false])
  })

  test('a join greeted at once never says it holds the text', async () => {
    const window = await sessionWindow()
    const seen: boolean[] = []
    window.type('mine ')
    await window.settle(HELLO_MS)
    seen.push(window.session.awaiting.value)

    expect(seen).toEqual([false])
  })

  test('a join whose hello doesn\'t come for 20 s says the server can\'t be reached, is ended, not as a close, and joined again at once, keeping typing held until the new join is greeted', async () => {
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    const first = window.join()
    window.type('early ')
    await window.settle(2 * JOIN_MS - 1)
    const before = [window.session.unreachable.value, first.ended]
    server.answer.hello = hello
    await window.settle(1)
    const after = [first.ended, window.join() !== first, server.asks.length, window.calls.some(call => call[0] === 'failed' && call[1] === UNREACHABLE_MESSAGE)]
    await window.settle()

    expect([before, after, window.session.unreachable.value, window.input.locked, window.keys, window.text(), server.text(room()), window.failure()]).toEqual([[false, false], [true, true, 2, true], false, false, [], 'early Hello', 'early Hello', undefined])
  })

  test('a join closed before its 20 s, whose next join is still syncing at 20 s, never says the server can\'t be reached', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    const first = window.join()
    await window.settle(2 * JOIN_MS - 500)
    server.answer.holdJoins = true
    server.close(window.provider())
    await window.settle(1000)
    const syncing = [first.ended, window.join() !== first, window.builds.length]

    expect([syncing, window.session.unreachable.value, window.failure()]).toEqual([[true, true, 1], false, undefined])
  })

  test('a text whose hello never comes is joined again each 20 s, saying all the while that the server can\'t be reached', async () => {
    server.answer.hello = () => undefined
    const window = await sessionWindow()

    await window.settle(4 * JOIN_MS)

    expect([server.asks.length, window.session.unreachable.value, window.failure()]).toEqual([3, true, UNREACHABLE_MESSAGE])
  })

  test.each([[-1, false], [1, true]])('a hello %i ms from the 20 s limit ends the join only once the limit has passed, and the keys held are typed once', async (offset, ends) => {
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    const first = window.join()
    const old = window.provider()
    window.type('early ')
    await window.settle(2 * JOIN_MS + offset)
    server.answer.hello = hello
    server.raw(old, encodeMessage('toWindow', { type: 'hello', gen: server.state.gen, ops: server.state.ops, base: server.save(room()) }))
    greet()
    await window.settle(HELLO_MS)

    expect([first.ended, window.input.locked, window.text(), server.text(room())]).toEqual([ends, false, 'early Hello', 'early Hello'])
  })

  test('a join whose hello never comes while an op holds the text is ended at 20 s and joined again, and the keys held through both go in once, at the new join\'s hello', async () => {
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    const window = await sessionWindow()
    const first = window.join()
    window.type('early ')
    await window.settle(5000)
    const prior = server.save(room())
    server.lock(room())
    await window.settle(2 * JOIN_MS - 5001)
    server.answer.hello = hello
    await window.settle(1)
    const ended = first.ended
    server.tell(room(), { type: 'lock', opId: 'op-1', until: Date.now() + 5000 })
    await window.settle()
    const held = [window.input.locked, window.text()]
    server.unlock(room(), { saved: prior })
    await window.settle(HELLO_MS)

    expect([ended, window.join() !== first, held, window.input.locked, window.text(), server.text(room())]).toEqual([true, true, [true, 'early Hello'], false, 'early Hello', 'early Hello'])
  })
})

describe('a server closing one session', () => {
  test('36: ends that window\'s join, and it rejoins fresh on the same socket', async () => {
    const window = await sessionWindow()
    const first = window.join()

    server.close(window.provider())
    await window.settle()

    expect([first.ended, window.join() !== first, window.builds.length, server.sockets.length, window.session.conflict.value]).toEqual([true, true, 2, 1, undefined])
  })

  test('36: a session the server keeps closing rejoins ever more slowly, never in a tight loop', async () => {
    const window = await sessionWindow()
    let joins = 0
    for (let close = 0; close < 6; close++) {
      server.sessions(room()).forEach(session => server.close(session))
      await window.settle(100)
      joins = server.sessions(room()).length ? joins + 1 : joins
    }

    expect(joins).toBeLessThan(4)
  })

  test('37: a `lineage` moves the window to that gen, with its unsaved words in the message', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    server.state.gen = 1
    server.tell(room(), { type: 'lineage', gen: 1 })
    await window.settle()

    expect([server.open(), window.join().name, window.session.conflict.value?.text]).toEqual([[room(1)], room(1), 'mine Hello'])
  })

  test('37: a window whose typing was all saved moves to a new gen with no message, its base being the last save', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    await window.settle()
    server.set(room(1), 'mine Hello')
    server.state.gen = 1
    server.tell(room(), { type: 'lineage', gen: 1 })
    await window.settle()

    expect([window.join().name, window.text(), window.session.conflict.value]).toEqual([room(1), 'mine Hello', undefined])
  })

  test('37: typing after the last save still shows in the message on a move to a new gen', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    window.type('more ')
    await window.settle()
    server.set(room(1), 'mine Hello')
    server.state.gen = 1
    server.tell(room(), { type: 'lineage', gen: 1 })
    await window.settle()

    expect(window.session.conflict.value?.text).toBe('more mine Hello')
  })

  test('a `lineage` naming a lower gen moves the window down to it', async () => {
    const window = await sessionWindow()
    server.state.gen = 3
    server.tell(room(), { type: 'lineage', gen: 3 })
    await window.settle()
    server.state.gen = 1
    server.tell(room(3), { type: 'lineage', gen: 1 })
    await window.settle()

    expect(window.join().name).toBe(room(1))
  })

  test('37: a window that later joins the text again joins the newest gen', async () => {
    const window = await sessionWindow()
    server.state.gen = 2
    server.tell(room(), { type: 'lineage', gen: 2 })
    await window.settle()
    window.session.disconnect()

    window.session.connect()
    await window.settle()

    expect(window.join().name).toBe(room(2))
  })

  test('a refused window goes read-only with the message, shows its unsaved words with Copy only, and never rejoins until connect', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.refuse(window.provider())
    await window.settle(60_000)
    const refused = [window.session.refused.value, window.session.conflict.value, window.calls.filter(([call]) => call === 'failed' || call === 'conflict'), server.open()]

    window.session.connect()
    await window.settle()

    expect([refused, window.session.refused.value, server.open()]).toEqual([[true, { text: 'mine Hello', copyOnly: true }, [['failed', REFUSED_MESSAGE]], []], false, [room()]])
  })

  test('a join refused to be tried again, as Redis lost or the API unanswering, joins again, more slowly each time, and is never refused for good', async () => {
    server.answer.deny.push(TRY_AGAIN_REASON, TRY_AGAIN_REASON)
    const window = await sessionWindow()
    const backingOff = [server.providers.length, server.open()]
    await window.settle(1000)

    expect([backingOff, server.providers.length, server.open(), window.session.refused.value, window.calls.filter(([call]) => call === 'failed')]).toEqual([[2, []], 3, [room()], false, []])
  })

  test('a join refused as an update the room would not take joins again at once with a new editor ID, and is never refused for good', async () => {
    server.answer.deny.push(UNAPPLIED_REASON)
    const window = await sessionWindow()

    expect([server.providers.length, server.asks.length, server.open(), window.session.refused.value, window.calls.filter(([call]) => call === 'failed')]).toEqual([2, 2, [room()], false, []])
  })

  test('a window closed to join again, whose unsaved words were taken out while it was away, shows them once it is let in again', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.issuing.hold = true
    server.close(window.provider(), 'cwa:closed')
    await window.settle()
    server.opAway(room(), prior, () => server.set(room(), 'Hello'))
    server.releaseIds()
    await window.settle()

    expect([window.text(), window.session.conflict.value, window.session.refused.value, server.open()]).toEqual(['Hello', { text: 'mine Hello' }, false, [room()]])
  })

  test('a refused window is editable again, its message cleared, once its text\'s name changes and that join is let in', async () => {
    const window = await sessionWindow()
    server.refuse(window.provider())
    await window.settle()
    const refused = [window.session.refused.value, server.open()]

    window.name.value = '/component/2#html'
    await window.settle()

    expect([refused, window.session.refused.value, server.open(), window.failure(), window.calls.at(-1)]).toEqual([[true, []], false, [room(0, '/component/2#html')], undefined, ['saved']])
  })

  test('a refused window connected again is editable at once, and its message cleared once that join is let in', async () => {
    const window = await sessionWindow()
    server.refuse(window.provider())
    await window.settle()
    window.session.disconnect()
    await window.settle()
    const refused = [window.session.refused.value, window.failure()]

    window.session.connect()
    await window.settle()

    expect([refused, window.session.refused.value, window.failure(), window.calls.at(-1)]).toEqual([[true, REFUSED_MESSAGE], false, undefined, ['saved']])
  })

  test('a refused window connected again with its own words still unsaved stays pending once its message is cleared, without showing saved first', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.refuse(window.provider())
    await window.settle()
    window.session.disconnect()
    await window.settle()

    window.session.connect()
    await window.settle()

    expect([window.session.refused.value, window.text(), window.failure(), window.calls.slice(window.calls.findLastIndex(([call]) => call === 'failed') + 1)]).toEqual([false, 'mine Hello', undefined, [['resolved'], ['pending']]])
  })

  test('a window that rejoins with typing pending, never refused, is never marked saved', async () => {
    const window = await sessionWindow()
    window.type('waiting ')
    await window.settle()
    server.socket().drop()
    server.socket().back()
    await window.settle()

    expect([window.calls.filter(([call]) => call === 'saved'), window.calls.filter(([call]) => call === 'pending').length]).toEqual([[], 1])
  })

  test('a refused window whose next join is refused too stays refused', async () => {
    const window = await sessionWindow()
    server.refuse(window.provider())
    await window.settle()
    server.answer.deny.push('permission-denied')

    window.name.value = '/component/2#html'
    await window.settle()

    expect([window.session.refused.value, window.failure(), window.calls.filter(([call]) => call === 'saved')]).toEqual([true, REFUSED_MESSAGE, []])
  })

  test('a refused window that typed nothing shows no message', async () => {
    const window = await sessionWindow()

    server.refuse(window.provider())
    await window.settle()

    expect([window.session.refused.value, window.session.conflict.value]).toEqual([true, undefined])
  })
})

describe('a join to a room holding items it can\'t place yet', () => {
  test('keeps none of them, is let in, and has the whole text once the room places them', async () => {
    const other = peer(9001, Y.encodeStateAsUpdate(server.room(room()).owner.doc))
    const line = () => (other.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    const placed = Y.encodeStateVector(other.doc)
    line().insert(0, 'one ')
    const first = Y.encodeStateAsUpdate(other.doc, placed)
    const later = Y.encodeStateVector(other.doc)
    line().insert(4, 'two ')
    line().delete(0, 1)
    Y.applyUpdate(server.room(room()).owner.doc, Y.encodeStateAsUpdate(other.doc, later), 'elsewhere')

    const window = await sessionWindow()
    const waiting = [window.doc().store.pendingStructs, window.doc().store.pendingDs]
    Y.applyUpdate(server.room(room()).owner.doc, first, 'elsewhere')
    await window.settle()

    expect([waiting, server.providers.length, window.text(), server.text(room())]).toEqual([[null, null], 1, 'ne two Hello', 'ne two Hello'])
  })
})

describe('the editor IDs a join names', () => {
  const FIRST = 2 ** 53 - 10_000
  const named = (window: SessionWindow) => window.provider().tokens.at(-1)!.split(',').map(pair => Number(pair.split('.')[0])).sort()

  test('a join first asks the server for its editor ID, for its text and gen, and its fresh doc and caret write under that ID, the one its token names', async () => {
    const window = await sessionWindow()

    expect([server.asks, window.doc().clientID, window.join().provider.awareness?.clientID, window.provider().tokens]).toEqual([[{ text: TEXT, gen: 0, credentials: 'same-origin' }], FIRST, FIRST, [pairFor(FIRST)]])
  })

  test('a rejoin asks for a new ID, and names it, the pair of every ID its unsaved words were typed under and the one its editor types under, and merges those words', async () => {
    const window = await sessionWindow()
    const first = window.doc().clientID
    server.socket().drop()
    window.type('one ')
    server.socket().back()
    await window.settle()
    const second = window.doc().clientID
    server.socket().drop()
    server.socket().back()
    await window.settle()

    expect([[first, second], window.provider().tokens.at(-1), window.text(), server.asks.length]).toEqual([[FIRST, FIRST + 1], [pairFor(FIRST + 2), pairFor(FIRST), pairFor(FIRST + 1)].join(','), 'one Hello', 3])
  })

  test('a rejoin names no ID whose words a save already holds but the one its editor types under', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    await window.settle()
    server.socket().drop()
    server.socket().back()
    await window.settle()
    const typing = window.doc().clientID
    server.socket().drop()
    server.socket().back()
    await window.settle()

    expect([named(window), window.text()]).toEqual([[typing, window.doc().clientID].sort(), 'mine Hello'])
  })

  test('a rejoin with every word saved names the ID its editor still types under, so what is typed there after the join is asked for is the window\'s own once it syncs, with no conflict message', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    await window.settle()
    const typing = window.doc().clientID
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    window.type('late ')
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()

    expect([named(window), window.text(), server.text(room()), window.session.conflict.value]).toEqual([[typing, window.doc().clientID].sort(), 'late mine Hello', 'late mine Hello', undefined])
  })

  test('a window that rejoins 70 times, typing and saving between each, never names more than 64 IDs and is never refused', async () => {
    const window = await sessionWindow()
    for (let at = 0; at < 70; at++) {
      window.type(`w${at} `)
      await window.settle()
      server.tell(room(), { type: 'saved', base: server.save(room()) })
      await window.settle()
      server.socket().drop()
      server.socket().back()
      await window.settle()
    }
    const longest = Math.max(...server.providers.flatMap(provider => provider.tokens.map(token => token.split(',').length)))

    expect([server.providers.length, longest <= 64, window.session.refused.value]).toEqual([71, true, false])
  })

  test('a window with unsaved words under more than 63 IDs names the pairs of the 63 newest after its fresh doc\'s', async () => {
    server.state.base = server.save(room())
    const window = await sessionWindow()
    const ids: number[] = []
    for (let at = 0; at < 70; at++) {
      window.type(`w${at} `)
      ids.push(window.doc().clientID)
      await window.settle()
      server.socket().drop()
      server.socket().back()
      await window.settle()
    }

    expect(window.provider().tokens.at(-1)).toBe([window.doc().clientID, ...ids.slice(-63)].map(pairFor).join(','))
  })

  test('a window with unsaved words under 63 IDs whose last join typed nothing names those 63 after its fresh doc\'s, and rejoins with no conflict message', async () => {
    server.state.base = server.save(room())
    const window = await sessionWindow()
    const ids: number[] = []
    for (let at = 0; at < 63; at++) {
      window.type(`w${at} `)
      ids.push(window.doc().clientID)
      await window.settle()
      server.socket().drop()
      server.socket().back()
      await window.settle()
    }
    server.socket().drop()
    server.socket().back()
    await window.settle()

    expect([window.provider().tokens.at(-1), window.session.conflict.value]).toEqual([[window.doc().clientID, ...ids].map(pairFor).join(','), undefined])
  })

  test('a rejoin after the cookie becomes another person\'s names only the ID issued to them, though the window has words unsaved, and joins at once', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    server.issuing.user = BOB
    const before = server.providers.length

    server.socket().back()
    await window.settle()

    expect([server.providers.slice(before).map(provider => provider.tokens), window.text()]).toEqual([[[pairFor(server.issuing.next - 1)]], 'Hello'])
  })

  test('a field remounted while the socket is connected names, in its first token, the IDs of its record\'s words the room lacks', async () => {
    const first = await sessionWindow()
    server.socket().drop()
    first.type('offline ')
    const typedUnder = first.doc().clientID
    first.session.disconnect()
    server.socket().back()
    await first.settle()

    const again = await sessionWindow()

    expect([again.provider().tokens, again.text(), server.text(room())]).toEqual([[[pairFor(server.issuing.next - 1), pairFor(typedUnder)].join(',')], 'offline Hello', 'offline Hello'])
  })

  test('a join the server issues no editor ID for, as the API refuses it, goes read-only with the refused message and its unsaved words to copy, and opens nothing', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    server.issuing.answers.push(403)
    server.socket().back()
    await window.settle(60_000)

    expect([window.session.refused.value, window.session.conflict.value, window.calls.filter(([call]) => call === 'failed'), server.providers.length, server.asks.length]).toEqual([true, { text: 'offline Hello', copyOnly: true }, [['failed', REFUSED_MESSAGE]], 1, 2])
  })

  test('a join whose ID can\'t be had asks again, more slowly each time, and joins once it is had', async () => {
    server.issuing.answers.push('unreachable', 503, 'unreachable')
    const window = await sessionWindow()
    const first = server.asks.length
    await window.settle(999)
    const before = server.asks.length
    await window.settle(1)
    await window.settle(2000)

    expect([first, before, server.asks.length, window.builds.length, window.session.refused.value]).toEqual([2, 2, 4, 1, false])
  })

  test('a join whose ID can\'t be had waits up to half as long again as each slower ask, by its own draw, so windows closed together ask apart', async () => {
    server.issuing.answers.push('unreachable', 503, 'unreachable')
    const draws = [0.5, 0.25]
    const window = await sessionWindow({ random: () => draws.shift() ?? 0 })
    await window.settle(1249)
    const before = server.asks.length
    await window.settle(1)
    const second = server.asks.length
    await window.settle(2249)
    const beforeThird = server.asks.length
    await window.settle(1)

    expect([before, second, beforeThird, server.asks.length, window.builds.length]).toEqual([2, 3, 3, 4, 1])
  })

  test('a join refused again and again, each ask and join taking 10 s, keeps waiting its longest once it has slowed to that, however long its draws make each wait', async () => {
    server.answer.deny.push(...Array(20).fill(TRY_AGAIN_REASON))
    server.answer.takes = 10_000
    server.issuing.takes = 10_000
    const window = await sessionWindow({ random: () => 1 })
    const asked: number[] = []
    for (let at = 0; at < 600; at++) {
      const before = server.asks.length
      await window.settle(1000)
      server.asks.length > before && asked.push(at)
    }
    const gaps = asked.slice(1).map((at, index) => at - asked[index]!)

    expect(gaps.slice(-3)).toEqual([65, 65, 65])
  })

  test('a join whose ID can\'t be had for minutes, each ask taking a moment, asks at most once each 30 s once it has slowed to that', async () => {
    server.issuing.answers.push(...Array(40).fill(503))
    server.issuing.takes = 100
    const window = await sessionWindow()
    await window.settle(60_000)
    const slowed = server.asks.length
    await window.settle(120_000)

    expect(server.asks.length - slowed).toBeLessThanOrEqual(4)
  })

  test('an ID that can\'t be had for 8 s shows the waiting notice, and for 20 s says the server can\'t be reached, until one is had', async () => {
    server.issuing.answers.push(...Array(6).fill(503))
    const window = await sessionWindow()
    await window.settle(8000)
    const waiting = [window.session.ladder.value, window.session.unreachable.value]
    await window.settle(2 * JOIN_MS - 8000)
    const unreachable = [window.session.ladder.value, window.session.unreachable.value, window.calls.filter(([call]) => call === 'failed')]

    await window.settle(60_000)

    expect([waiting, unreachable, [window.session.ladder.value, window.session.unreachable.value, window.failure(), window.builds.length]]).toEqual([['waiting', false], ['waiting', true, [['failed', UNREACHABLE_MESSAGE]]], [undefined, false, undefined, 1]])
  })

  test('a rejoin whose ID can\'t be had for 20 s says the server can\'t be reached, though the first ID came at once', async () => {
    const window = await sessionWindow()
    server.issuing.answers.push(...Array(6).fill(503))
    server.socket().drop()
    server.socket().back()
    await window.settle(2 * JOIN_MS)

    expect(window.session.unreachable.value).toBe(true)
  })

  test('IDs that come at once tell the saver nothing', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    server.socket().back()
    await window.settle()

    expect([window.builds.length, window.calls]).toEqual([2, []])
  })

  test('a session that disconnects while its ID can\'t be had never says the server can\'t be reached', async () => {
    server.issuing.answers.push(...Array(8).fill(503))
    const window = await sessionWindow()
    await window.settle(1000)
    window.session.disconnect()
    await window.settle(60_000)

    expect([window.session.unreachable.value, window.session.ladder.value, server.asks.length]).toEqual([false, undefined, 3])
  })

  test('an ID that takes over 2 s shows the loader, and over 8 s the waiting notice, until it comes', async () => {
    server.issuing.hold = true
    const window = await sessionWindow()
    await window.settle(2000)
    const loading = window.session.ladder.value
    await window.settle(6000)
    const waiting = window.session.ladder.value

    server.releaseIds()
    await window.settle()

    expect([loading, waiting, window.session.ladder.value, window.builds.length]).toEqual(['loading', 'waiting', undefined, 1])
  })

  test.each([
    ['disconnects', (window: SessionWindow) => window.session.disconnect()],
    ['turns alone', (window: SessionWindow) => {
      window.alone.value = true
    }],
  ])('a session that %s while its ID is asked for opens nothing once it comes, and shows no loader', async (_, away) => {
    server.issuing.hold = true
    const window = await sessionWindow()
    away(window)
    await window.settle(3000)

    server.releaseIds()
    await window.settle()

    expect([server.providers.length, window.session.joined.value, window.session.ladder.value]).toEqual([0, undefined, undefined])
  })

  test('connect while its ID is asked for asks once', async () => {
    server.issuing.hold = true
    const window = await sessionWindow()

    window.session.connect()
    server.releaseIds()
    await window.settle()

    expect([server.asks.length, server.providers.length]).toEqual([1, 1])
  })

  test('a join closed because the room would not take its typing shows its unsaved words in the message and joins again on a fresh doc naming that alone, never read-only', async () => {
    const window = await sessionWindow()
    const first = window.doc()
    window.type('mine ')
    await window.settle()

    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle()

    expect([window.session.refused.value, window.session.conflict.value, window.doc() !== first, named(window), window.calls.filter(([call]) => call === 'failed')]).toEqual([false, { text: 'mine Hello' }, true, [window.doc().clientID], []])
  })

  test('a rejoin whose merge the room would not take shows the merged words in the message instead', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    server.socket().back()
    await window.settle()

    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle()

    expect([window.session.refused.value, window.session.conflict.value, window.builds.length]).toEqual([false, { text: 'offline Hello' }, 3])
  })

  test('a window the room keeps refusing rejoins ever more slowly, never in a tight loop', async () => {
    const window = await sessionWindow()
    const joins = () => server.providers.length
    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle()
    const once = joins()
    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle(500)

    expect([once, joins()]).toEqual([2, 2])
  })
})

describe('a lock', () => {
  test('locks input at once, then answers `locked` with its state vector after its typing', async () => {
    const window = await sessionWindow()
    const order: string[] = []
    window.ports.lockInput = vi.fn(() => {
      order.push(`lockInput ${window.provider().stateless.filter(payload => payload.includes('"locked"')).length}`)
    })
    window.type('typed ')

    server.lock(room())
    const synchronous = [...order, window.session.locked.value]
    await window.settle()
    const locked = sent(window, 'locked')

    expect([synchronous, locked.length, Y.decodeStateVector((locked[0] as { sv: Uint8Array }).sv), server.text(room())]).toEqual([['lockInput 0', true], 1, Y.decodeStateVector(Y.encodeStateVector(window.doc())), 'typed Hello'])
  })

  test('answers `locked` with a snapshot of its doc too, so an erase it made before the lock is waited for', async () => {
    const window = await sessionWindow()
    window.type('typed ')
    await window.settle()
    ;((window.doc().getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 6)

    server.lock(room())
    await window.settle()
    const [locked] = sent(window, 'locked') as { seen: Uint8Array }[]

    expect(Y.equalSnapshots(Y.decodeSnapshot(locked!.seen), Y.snapshot(window.doc()))).toBe(true)
  })

  test('a renewal of the same lock answers once', async () => {
    const window = await sessionWindow()

    server.lock(room())
    server.lock(room())
    await window.settle()

    expect(sent(window, 'locked').length).toBe(1)
  })

  test('16: a window turns editable only once it holds the op\'s edit', async () => {
    const window = await sessionWindow()
    const greeted = window.ports.unlockInput.mock.calls.length
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior })
    await window.settle()
    const waiting = [window.session.locked.value, window.ports.unlockInput.mock.calls.length - greeted]

    server.release(window.provider())
    await window.settle()

    expect([waiting, window.session.locked.value, window.text(), window.ports.unlockInput.mock.calls.slice(greeted)]).toEqual([[true, 0], false, 'Restored', [[true]]])
  })

  test('16: an edit that only adds is waited for too', async () => {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.typeElsewhere(room(), 'theirs ')
    server.unlock(room(), { saved: prior })
    await window.settle()
    const waiting = window.session.locked.value

    server.release(window.provider())
    await window.settle()

    expect([waiting, window.session.locked.value, window.text()]).toEqual([true, false, 'theirs Hello'])
  })

  test('16: an edit that only deletes is waited for too', async () => {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.set(room(), '')
    server.unlock(room(), { saved: prior })
    await window.settle()
    const waiting = window.session.locked.value

    server.release(window.provider())
    await window.settle()

    expect([waiting, window.session.locked.value, window.text()]).toEqual([true, false, ''])
  })

  test('an unlock whose edit doesn\'t arrive in 2 s ends the join and rejoins', async () => {
    const window = await sessionWindow()
    const first = window.join()
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior })
    await window.settle(COVER_MS)

    expect([first.ended, window.join() !== first, window.text(), window.session.locked.value, window.session.conflict.value]).toEqual([true, true, 'Restored', false, undefined])
  })

  test('a window shows the conflict message at an unlock for its words a take-out removed, though the unlock\'s save holds them', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    let takenOut: Y.Snapshot['ds'] | undefined
    server.room(room()).owner.doc.once('afterTransaction', (transaction: Y.Transaction) => takenOut = transaction.deleteSet)
    server.set(room(), 'Hello')
    const cut = server.save(room())
    server.unlock(room(), { saved: cut, takeOut: Y.encodeSnapshot(Y.createSnapshot(takenOut!, new Map())) })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Hello', 'mine Hello'])
  })

  test('a window whose unlock\'s edit never arrived shows its taken-out words when it rejoins', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    server.hold(window.provider())
    let takenOut: Y.Snapshot['ds'] | undefined
    server.room(room()).owner.doc.once('afterTransaction', (transaction: Y.Transaction) => takenOut = transaction.deleteSet)
    server.set(room(), 'Hello')
    const cut = server.save(room())
    server.state.base = cut
    server.tell(room(), { type: 'saved', base: cut })
    server.unlock(room(), { saved: cut, takeOut: Y.encodeSnapshot(Y.createSnapshot(takenOut!, new Map())) })
    await window.settle(COVER_MS + HELLO_MS)

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Hello', 'mine Hello'])
  })

  test('18: a lock that expires ends the join, and the window rejoins through the fence, with its held keys in the message', async () => {
    const window = await sessionWindow()
    const first = window.join()
    server.state.base = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    window.type('held ')
    await window.settle(LOCK_EXPIRES_MS)

    expect([first.ended, window.join() !== first, window.session.conflict.value?.text, window.session.locked.value, window.text()]).toEqual([true, true, 'held mine Hello', false, 'mine Hello'])
  })

  test('18: a lock renewed within 20 s never expires', async () => {
    const window = await sessionWindow()
    const first = window.join()
    server.lock(room())
    await window.settle(LOCK_EXPIRES_MS - 1000)
    server.tell(room(), { type: 'lock', opId: 'op-1', until: Date.now() + 5000 })
    await window.settle(LOCK_EXPIRES_MS - 1000)

    expect([first.ended, window.session.locked.value]).toEqual([false, true])
  })

  test('22: a window whose words were all saved shows nothing after an op, gets the notice, clears undo and replays its keys', async () => {
    const window = await sessionWindow()
    window.type('saved ')
    await window.settle()
    const prior = await savedAndLocked(window)
    window.type('held ')
    server.set(room(), 'saved Restored')
    server.unlock(room(), { saved: prior, notice: 'Restored by Ann' })
    await window.settle()

    expect([window.session.conflict.value, window.session.notice.value, window.ports.clearUndo.mock.calls.length, window.text(), window.session.locked.value]).toEqual([undefined, 'Restored by Ann', 1, 'held saved Restored', false])
  })

  test('an op\'s notice clears at the next lock', async () => {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)
    server.unlock(room(), { saved: prior, notice: 'Restored by Ann' })
    await window.settle()
    const shown = window.session.notice.value

    server.lock(room(), 'op-2')

    expect([shown, window.session.notice.value]).toEqual(['Restored by Ann', undefined])
  })

  test('20 and 24: unsaved words an outside write removed show the message, with the keys held during the lock', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    window.type('held ')
    server.set(room(), 'Outside')
    server.unlock(room(), { saved: prior, notice: 'Changed outside the editor' })
    await window.settle()

    expect([window.session.conflict.value, window.calls.filter(([call]) => call === 'conflict'), window.text(), window.session.notice.value]).toEqual([{ text: 'held mine Hello', notice: 'Changed outside the editor' }, [['conflict', 'held mine Hello']], 'Outside', undefined])
  })

  test('an op that changed nothing shows no message, though someone else erased the window\'s unsaved words while it held the lock, and the held keys replay', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    window.type('held ')
    server.set(room(), 'Hello')
    server.unlock(room(), { saved: prior, changed: false })
    await window.settle()

    expect([window.session.conflict.value, window.text(), window.session.locked.value]).toEqual([undefined, 'held Hello', false])
  })

  test('21: unsaved words a restore removed show the message', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior, notice: 'Restored by Ann' })
    await window.settle()

    expect(window.session.conflict.value?.text).toBe('mine Hello')
  })

  test('23: the publisher, whose cut save holds its words, shows nothing after a Publish', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    const cut = server.save(room())
    server.unlock(room(), { saved: cut, notice: 'Published by Ann' })
    await window.settle()

    expect([window.session.conflict.value, window.text(), window.session.locked.value]).toEqual([undefined, 'mine Hello', false])
  })

  test('a window joining during a lock is locked too, answers, and is released by the unlock', async () => {
    const window = await sessionWindow({ connect: false })
    server.state.ops++
    const prior = server.save(room())
    window.session.connect()
    await vi.advanceTimersByTimeAsync(0)
    server.tell(room(), { type: 'lock', opId: 'op-1', until: Date.now() + 5000 })
    await window.settle()
    const during = [window.session.locked.value, sent(window, 'locked').length]

    server.unlock(room(), { saved: prior })
    await window.settle()

    expect([during, window.session.locked.value, window.builds.length]).toEqual([[true, 1], false, 1])
  })

  test('a rejoin waits for a lock on its fresh join to end, then counts the op as a change', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    const prior = server.save(room())
    server.tell(room(), { type: 'lock', opId: 'op-9', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    const during = [window.builds.length, window.session.locked.value]

    server.unlock(room(), { opId: 'op-9', saved: prior })
    await window.settle()

    expect([during, window.builds.length, window.session.conflict.value?.text, server.text(room())]).toEqual([[1, true], 2, 'mine Hello', 'Hello'])
  })

  test('plain typing never shows the loader or locks, however long offline', async () => {
    const window = await sessionWindow()
    server.socket().drop()

    for (let second = 0; second < 60; second++) {
      window.type('a')
      await window.settle(1000)
    }

    expect([window.session.ladder.value, window.session.locked.value]).toEqual([undefined, false])
  })

  test('a window locked past 8 s shows "Waiting for the server…" until the unlock', async () => {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)
    await window.settle(2000)
    const loading = window.session.ladder.value
    await window.settle(6000)
    const waiting = window.session.ladder.value

    server.unlock(room(), { saved: prior })
    await window.settle()

    expect([loading, waiting, window.session.ladder.value]).toEqual(['loading', 'waiting', undefined])
  })

  test('typing another window sent before its `locked` reaches this one while locked', async () => {
    const window = await sessionWindow()
    server.lock(room())
    await window.settle()

    server.typeElsewhere(room(), 'theirs ')

    expect([window.text(), window.session.locked.value]).toEqual(['theirs Hello', true])
  })

  test.each([
    ['a lock with no id', '{"type":"lock","until":5}'],
    ['an unlock with a broken base', '{"type":"unlock","opId":"op-1","ops":3,"sv":"","edit":"","base":"%%","takeOut":"","prior":""}'],
    ['a lineage with a negative gen', '{"type":"lineage","gen":-1}'],
    ['a cut, which no window is sent', '{"type":"cut","opId":"op-1","conns":["c"]}'],
    ['no JSON at all', 'lock'],
  ])('%s changes nothing', async (_, payload) => {
    const window = await sessionWindow()
    const join = window.join()
    server.lock(room())
    await window.settle()

    server.raw(window.provider(), payload)
    await window.settle()

    expect([window.join() === join, join.ended, window.session.locked.value, window.session.conflict.value]).toEqual([true, false, true, undefined])
  })

  test('a lock for another op while an unlock still waits for its edit ends the join, and the rejoin shows the message for the words that edit removed', async () => {
    const window = await sessionWindow()
    const first = window.join()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room(), 'op-1')
    await window.settle()
    server.hold(window.provider())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior })
    await window.settle()

    server.lock(room(), 'op-2')
    await window.settle(HELLO_MS)

    expect([first.ended, window.join() !== first, window.session.conflict.value?.text]).toEqual([true, true, 'mine Hello'])
  })

  test('a lock that expires after its op\'s edit arrived without its unlock shows the words that edit removed', async () => {
    const window = await sessionWindow()
    const first = window.join()
    window.type('mine ')
    await window.settle()
    server.lock(room(), 'op-1')
    await window.settle()
    server.set(room(), 'Restored')
    await window.settle(LOCK_EXPIRES_MS)
    await window.settle(HELLO_MS)

    expect([first.ended, window.join() !== first, window.session.conflict.value?.text]).toEqual([true, true, 'mine Hello'])
  })

  test('a lock for another op after an op\'s edit arrived without its unlock keeps the first lock\'s copy, so the words that edit removed are shown', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.lock(room(), 'op-1')
    await window.settle()
    server.set(room(), 'Restored')
    await window.settle()
    server.lock(room(), 'op-2')
    await window.settle(LOCK_EXPIRES_MS)
    await window.settle(HELLO_MS)

    expect(window.session.conflict.value?.text).toBe('mine Hello')
  })

  test('a rejoin locked by the next op, whose unlock\'s save already holds the removal, still shows the words a missed op removed', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.lock(room(), 'op-1')
    await window.settle()
    server.set(room(), 'Restored')
    await window.settle()
    server.answer.holdJoins = true
    await window.settle(LOCK_EXPIRES_MS)
    server.tell(room(), { type: 'lock', opId: 'op-2', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved: server.save(room()) })
    await window.settle(HELLO_MS)

    expect(window.session.conflict.value?.text).toBe('mine Hello')
  })

  test('a rejoin whose fresh join ends while locked still decides on the window\'s own words, never that fresh join\'s copy', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId: 'op-9', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    await window.settle(LOCK_EXPIRES_MS)
    await window.settle(HELLO_MS)

    expect(window.session.conflict.value?.text ?? window.text()).toContain('mine')
  })

  test('a window whose words an op\'s save holds, and a later op removed while it was away, rejoins with no message', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.lock(room(), 'op-1')
    await window.settle()
    server.unlock(room(), { saved: server.save(room()) })
    await window.settle()
    server.socket().drop()
    server.state.ops++
    server.set(room(), 'Restored')
    server.state.base = server.save(room())
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([undefined, 'Restored'])
  })

  test('a window that drops after an op it was unlocked from, and whose rejoin an op locks, decides on its words since, never the copy from the first op\'s lock', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    const prior = await savedAndLocked(window)
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior })
    await window.settle()
    window.session.useTheirs()
    window.type('more ')
    await window.settle()
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId: 'op-9', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.set(room(), 'Again')
    server.unlock(room(), { opId: 'op-9', saved: prior })
    await window.settle(HELLO_MS)

    expect(window.session.conflict.value?.text).toBe('more Restored')
  })

  test('a lock for the next op once a waited-for edit has arrived locks the same join', async () => {
    const window = await sessionWindow()
    const first = window.join()
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior })
    await window.settle()
    server.release(window.provider())
    await window.settle()

    server.lock(room(), 'op-2')
    await window.settle()

    expect([first.ended, window.join() === first, window.session.locked.value]).toEqual([false, true, true])
  })

  test('an unlock or the op\'s own messages for another op change nothing', async () => {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)

    server.unlock(room(), { opId: 'op-2', saved: prior })
    await window.settle()

    expect(window.session.locked.value).toBe(true)
  })
})

describe('keys held through a Delete', () => {
  const DELETED = 'Deleted by Ann'

  async function deleting(typed = 'held ') {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)
    typed && window.type(typed)
    server.set(room(), 'Live')
    return { window, prior }
  }

  test('that type words show the conflict message with them typed into the live text, with its notice, and never go into the text', async () => {
    const { window, prior } = await deleting()

    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()

    expect([window.session.conflict.value, window.calls.filter(([call]) => call === 'conflict'), window.text(), server.text(room()), window.session.locked.value]).toEqual([{ text: 'held Live', notice: DELETED }, [['conflict', 'held Live']], 'Live', 'Live', false])
  })

  test('show the message though the Delete changed nothing in the room', async () => {
    const { window, prior } = await deleting()

    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true, changed: false })
    await window.settle()

    expect([window.session.conflict.value?.text, window.text()]).toEqual(['held Live', 'Live'])
  })

  test('none held: the Delete shows only its notice', async () => {
    const { window, prior } = await deleting('')

    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()

    expect([window.session.conflict.value, window.session.notice.value, window.text()]).toEqual([undefined, DELETED, 'Live'])
  })

  test('Keep mine puts those keys onto the live text', async () => {
    const { window, prior } = await deleting()
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()

    await window.session.keepMine()
    await window.settle()

    expect([sent(window, 'start'), server.text(room()), window.text(), window.session.conflict.value]).toEqual([[], 'held Live', 'held Live', undefined])
  })

  test('Keep mine puts the keys onto the text as it is by then, keeping what others typed since', async () => {
    const { window, prior } = await deleting()
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()
    server.typeElsewhere(room(), ' theirs', 4)
    await window.settle()

    await window.session.keepMine()
    await window.settle()

    expect([server.text(room()), window.text()]).toEqual(['held Live theirs', 'held Live theirs'])
  })

  test('Use theirs drops them, starts nothing and leaves the live text', async () => {
    const { window, prior } = await deleting()
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()

    window.session.useTheirs()
    await window.settle()

    expect([sent(window, 'start'), window.session.conflict.value, window.text(), server.text(room())]).toEqual([[], undefined, 'Live', 'Live'])
  })

  test('while another conflict message is open leave it as it is, and are never typed in', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    server.set(room(), 'Outside')
    server.unlock(room(), { saved: prior, notice: 'Changed outside the editor' })
    await window.settle()
    const open = window.session.conflict.value
    server.lock(room(), 'op-2')
    await window.settle()
    window.type('held ')
    server.set(room(), 'Live')

    server.unlock(room(), { opId: 'op-2', saved: server.save(room()), notice: DELETED, deleted: true })
    await window.settle()

    expect([window.session.conflict.value === open, window.ports.held.mock.calls.length]).toEqual([true, 1])
  })

  async function missedWhileOpen() {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    const before = server.save(room())
    server.set(room(), 'Outside')
    server.unlock(room(), { saved: prior, prior: before, notice: 'Changed outside the editor' })
    await window.settle()
    const open = window.session.conflict.value
    window.type('own ')
    await window.settle()
    server.lock(room(), 'op-2')
    await window.settle()
    window.keys.push('held ')
    server.socket().drop()
    server.ranAway(room(), prior, () => server.set(room(), 'Live'))
    server.socket().back()
    await window.settle(HELLO_MS)
    return { window, open }
  }

  test('that a hello shows an op the window missed removed, while another conflict message is open, are shown as soon as Use theirs closes it, with Keep mine', async () => {
    const { window, open } = await missedWhileOpen()
    const meanwhile = window.session.conflict.value === open
    window.session.useTheirs()
    const atOnce = window.session.conflict.value
    await window.settle()
    const shown = window.session.conflict.value
    const during = window.text()
    await window.session.keepMine()
    await window.settle()

    expect([meanwhile, atOnce, shown, during, server.text(room())]).toEqual([true, { text: 'held own Outside' }, { text: 'held own Outside' }, 'Live', 'held own Live'])
  })

  test('that a hello shows an op the window missed removed, while another conflict message is open whose Keep mine is chosen, are shown once that keep is in, and their Keep mine puts in only their words', async () => {
    const { window } = await missedWhileOpen()
    await window.session.keepMine()
    await window.settle()
    const first = server.text(room())
    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()

    expect([first, shown, window.failure(), window.session.conflict.value, server.text(room())]).toEqual(['mine Live', { text: 'held own Outside' }, undefined, undefined, 'held own mine Live'])
  })

  test('a message waiting behind one whose Keep mine is chosen closes with Use theirs, opening the one after it', async () => {
    const { window } = await missedWhileOpen()
    window.type('also ')
    await window.settle()
    server.lock(room(), 'op-3')
    await window.settle()
    window.keys.push('more ')
    server.socket().drop()
    server.set(room(), 'Again')
    server.state.base = server.save(room())
    server.socket().back()
    await window.settle(HELLO_MS)
    await window.session.keepMine()
    await window.settle()
    const second = window.session.conflict.value

    window.session.useTheirs()
    await window.settle()
    const third = window.session.conflict.value
    window.session.useTheirs()
    await window.settle()

    expect([second?.text, third?.text.includes('more also'), window.session.conflict.value, window.popover(), window.session.locked.value]).toEqual(['held own Outside', true, undefined, undefined, false])
  })

  test('that a hello shows an op the window missed removed, queued behind a conflict message whose Keep mine is chosen, are never shown again once the field leaves the text', async () => {
    const { window } = await missedWhileOpen()
    await window.session.keepMine()
    await window.settle()
    const from = window.calls.length

    window.session.disconnect()
    await window.settle()

    expect([window.calls.slice(from).filter(([call]) => call === 'conflict'), window.session.conflict.value]).toEqual([[], undefined])
  })

  function deletedUnlocked() {
    const prior = server.save(room())
    server.state.ops++
    server.set(room(), 'Live')
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]
    server.state.notice = DELETED
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    server.state.base = server.save(room())
  }

  test('whose lock never came, heard by a rejoin before a hello from while the Delete ran, have the rejoin decided as after a Delete, and the next rejoin not, though its hello names that Delete', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    const answer = server.answer.hello
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle()
    const during = server.helloOf(server.room(room()))
    deletedUnlocked()
    await window.settle()
    server.answer.hello = answer

    server.tell(room(), during)
    await window.settle()
    const shown = [window.session.conflict.value, window.text(), server.text(room())]
    window.session.useTheirs()
    await window.settle()
    server.socket().drop()
    window.type('later ')
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([shown, window.session.conflict.value, server.text(room())]).toEqual([[{ text: 'offline Live', notice: DELETED }, 'Live', 'Live'], undefined, 'later Live'])
  })

  test('whose lock never came, heard by a connected window, leave its next rejoin to merge typing made on the live text after it, as never held through the Delete', async () => {
    const window = await sessionWindow()
    deletedUnlocked()
    await window.settle()

    server.socket().drop()
    window.type('offline ')
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text(), server.text(room())]).toEqual([undefined, 'offline Live', 'offline Live'])
  })

  test('heard at a rejoin made under its lock, after the hello, are never taken for a Delete again at the next rejoin, whose offline typing goes in', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    const prior = await savedAndLocked(window)
    await rejoinedUnder(window, 'op-1')
    server.set(room(), 'Live')
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]
    server.state.notice = DELETED
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()
    const first = window.session.conflict.value
    server.state.base = server.save(room())

    server.socket().drop()
    window.type('later ')
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([first, window.session.conflict.value, window.text(), server.text(room())]).toEqual([undefined, undefined, 'later Live', 'later Live'])
  })

  test('whose unlock the window missed while its connection dropped are shown once the owner\'s hello says the Delete ran', async () => {
    const { window } = await deleting()
    server.socket().drop()
    server.state.running = undefined
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]
    server.state.notice = DELETED
    server.state.base = server.save(room())

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text(), server.text(room())]).toEqual([{ text: 'held Live', notice: DELETED }, 'Live', 'Live'])
  })

  test('whose unlock the window missed show the conflict message with the Delete\'s notice, though an op after it left another', async () => {
    const { window } = await deleting()
    server.socket().drop()
    server.state.running = undefined
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]
    server.state.ops++
    Object.assign(server.state, { notice: 'Published by Bob', noticeOp: 'op-2', base: server.save(room()) })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([{ text: 'held Live', notice: DELETED }, 'Live'])
  })

  test('whose unlock the window missed show the conflict message for another tab\'s Delete, though its own tab\'s Delete ran after it', async () => {
    const window = await sessionWindow()
    const own = await startedHere(window, 'delete')
    await savedAndLocked(window, 'op-other')
    window.type('held ')
    server.set(room(), 'Live')
    server.socket().drop()
    server.state.running = undefined
    server.state.ops++
    server.state.deletes = [{ ops: server.state.ops - 1, opId: 'op-other', notice: DELETED }, { ops: server.state.ops, opId: own, notice: 'Deleted by Ann' }]
    Object.assign(server.state, { notice: 'Deleted by Ann', noticeOp: own, base: server.save(room()) })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([{ text: 'held Live', notice: DELETED }, 'Live'])
  })

  test('whose unlock the window missed go in once the owner\'s hello says the last Delete is one the window already saw', async () => {
    const { window, prior } = await deleting('')
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle()
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]
    server.lock(room(), 'op-2')
    await window.settle()
    window.type('held ')
    server.socket().drop()
    server.state.base = server.save(room())

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([undefined, 'held Live'])
  })

  test('that the deleter typed, whose unlock its window missed while its connection dropped, go into the live text once the owner\'s hello says its own tab\'s Delete ran, with no conflict message and no notice', async () => {
    const window = await sessionWindow()
    const opId = await startedHere(window, 'delete')
    await savedAndLocked(window, opId)
    window.type('held ')
    server.set(room(), 'Live')
    server.socket().drop()
    Object.assign(server.state, { deletes: [{ ops: server.state.ops, opId, notice: DELETED }], notice: DELETED, noticeOp: opId, base: server.save(room()) })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.session.notice.value, window.text(), server.text(room())]).toEqual([undefined, undefined, 'held Live', 'held Live'])
  })

  test('that the deleter typed go into the live text when an unlock of its own tab\'s Delete names the Delete and its notice, as it does to every connection but the one that started it, with no conflict message and no notice', async () => {
    const window = await sessionWindow()
    const opId = await startedHere(window, 'delete')
    const prior = await savedAndLocked(window, opId)
    window.type('held ')
    server.set(room(), 'Live')

    server.unlock(room(), { opId, saved: prior, notice: DELETED, deleted: true })
    await window.settle()

    expect([window.session.conflict.value, window.session.notice.value, window.text(), server.text(room())]).toEqual([undefined, undefined, 'held Live', 'held Live'])
  })

  test('that the deleter typed go into the live text when its own tab\'s Delete unlocks the join it rejoined on while that join waits for the owner\'s hello', async () => {
    const window = await sessionWindow()
    window.type('saved ')
    await window.settle()
    server.state.base = server.save(room())
    const opId = await startedHere(window, 'delete')
    await savedAndLocked(window, opId)
    window.type('held ')
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId, until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.set(room(), 'saved Live')
    server.state.base = server.save(room())

    server.unlock(room(), { opId, saved: server.state.base, notice: DELETED, deleted: true })
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.session.notice.value, window.text(), server.text(room())]).toEqual([undefined, undefined, 'held saved Live', 'held saved Live'])
  })

  test('that someone else typed still show the conflict message when the owner\'s hello names another tab\'s Delete', async () => {
    const window = await sessionWindow()
    await startedHere(window, 'publish')
    await savedAndLocked(window, 'op-other')
    window.type('held ')
    server.set(room(), 'Live')
    server.socket().drop()
    server.state.running = undefined
    Object.assign(server.state, { deletes: [{ ops: server.state.ops, opId: 'op-other', notice: DELETED }], notice: DELETED, noticeOp: 'op-other', base: server.save(room()) })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([{ text: 'held Live', notice: DELETED }, 'Live'])
  })

  test('whose unlock\'s edit doesn\'t arrive in 2 s are shown once the window rejoins', async () => {
    const window = await sessionWindow()
    const prior = await savedAndLocked(window)
    window.type('held ')
    server.hold(window.provider())
    server.set(room(), 'Live')

    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle(COVER_MS + HELLO_MS)

    expect([window.session.conflict.value?.text, window.text(), server.text(room())]).toEqual(['held Live', 'Live', 'Live'])
  })

  test('whose unlock reaches the rejoined join while it waits for the owner\'s hello are shown', async () => {
    const window = await sessionWindow()
    window.type('saved ')
    await window.settle()
    server.state.base = server.save(room())
    await savedAndLocked(window)
    window.type('held ')
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId: 'op-1', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.set(room(), 'saved Live')
    server.state.base = server.save(room())

    server.unlock(room(), { saved: server.state.base, notice: DELETED, deleted: true })
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value?.text, window.text(), server.text(room())]).toEqual(['held saved Live', 'saved Live', 'saved Live'])
  })
})

describe('Keep mine after a Delete seen on rejoining', () => {
  const DELETED = 'Deleted by Bob'
  const owner = () => server.room(room()).owner.doc
  const lineIn = (doc: Y.Doc, block = 0) => (doc.getXmlFragment('default').get(block) as Y.XmlElement).get(0) as Y.XmlText

  function deleteWhileAway(live: Node, by = DELETED) {
    server.room(room()).owner.set(live, 'owner')
    server.state.ops++
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-away', notice: by }]
    Object.assign(server.state, { notice: by, noticeOp: 'op-away', base: server.save(room()) })
  }

  async function away({ live = D(P('Live')), by = DELETED, hello = true, offline = (window: SessionWindow) => window.type(' mine', 5) } = {}) {
    const window = await sessionWindow()
    server.socket().drop()
    offline(window)
    deleteWhileAway(live, by)
    hello || (server.answer.hello = () => undefined)
    server.socket().back()
    await window.settle(HELLO_MS)
    return window
  }

  function unsent(window: SessionWindow, words: string, at: number) {
    const socket = server.socket()
    socket.status = 'disconnected'
    window.type(words, at)
    socket.queue.length = 0
    socket.status = 'connected'
  }

  test.each([
    ['another person', 'Deleted by Bob'],
    ['the same person in another tab', 'Deleted by Ann'],
  ])('after a Delete by %s, shows only the window\'s own typing on the live text, and Keep mine puts in only that typing, under the window\'s own editor ID', async (_, by) => {
    const window = await away({ by })
    const shown = [window.session.conflict.value, window.text()]
    const typedUnder = window.builds[0]!.join.doc.clientID

    await window.session.keepMine()
    await window.settle()

    expect([...shown, server.text(room()), writersOf(owner(), 'mine')]).toEqual([{ text: 'Live mine', notice: by }, 'Live', 'Live mine', [typedUnder]])
  })

  test('words and erasing of others the window heard that the room lacks never go in as its own', async () => {
    const window = await away({
      offline: (window) => {
        const other = new Y.Doc()
        Y.applyUpdate(other, Y.encodeStateAsUpdate(window.doc()))
        lineIn(other).insert(0, 'theirs ')
        lineIn(other).delete(7, 2)
        Y.applyUpdate(window.doc(), Y.encodeStateAsUpdate(other, Y.encodeStateVector(window.doc())), window.builds.at(-1)!.join.provider)
        window.type(' mine', 10)
      },
      live: D(P('Hello there')),
    })
    const mine = [window.builds[0]!.join.doc.clientID, window.doc().clientID]
    const before = Y.encodeStateVector(owner())
    const provider = window.provider()

    await window.session.keepMine()
    await window.settle()
    const added = Y.decodeUpdate(Y.encodeStateAsUpdate(owner(), before)).structs.map(struct => struct.id.client)

    expect([added.length > 0, added.every(client => mine.includes(client)), server.text(room()), window.provider() === provider]).toEqual([true, true, 'Hello there mine', true])
  })

  test('own erasing of words the live text still has is shown, and Keep mine puts in only that erasing', async () => {
    const window = await away({ live: D(P('Hello there')), offline: window => lineIn(window.doc()).delete(0, 2) })
    const shown = window.session.conflict.value
    const before = Y.encodeStateVector(owner())

    await window.session.keepMine()
    await window.settle()

    expect([shown, Y.decodeUpdate(Y.encodeStateAsUpdate(owner(), before)).structs.length, server.text(room())]).toEqual([{ text: 'llo there', notice: DELETED }, 0, 'llo there'])
  })

  test('keys held through a lock that erased a word the live text keeps, on a rejoin after a Delete while away, erase it once at Keep mine beside the own typing', async () => {
    server.room(room()).owner.set(D(P('Hello there')), 'seed')
    const window = await sessionWindow()
    unsent(window, ' mine', 11)
    window.ports.held.mockImplementation((copy: Y.Doc) => {
      const words = new Y.Doc()
      Y.applyUpdate(words, Y.encodeStateAsUpdate(copy))
      lineIn(words).delete(5, 6)
      return { text: 'Hello mine', words, typed: true }
    })
    server.lock(room())
    window.type('held ')
    await window.settle()
    server.socket().drop()
    server.state.running = undefined
    deleteWhileAway(D(P('Hello there')))
    server.socket().back()
    await window.settle(HELLO_MS)
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room())]).toEqual([{ text: 'Hello mine', notice: DELETED }, 'Hello mine'])
  })

  test('own letters typed inside a word someone else\'s Delete rewrote are shown, and kept, inside the live word put in its place', async () => {
    const window = await away({ live: D(P('Help')), offline: window => window.type('XY', 4) })
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()

    expect([shown, window.session.conflict.value, server.text(room())]).toEqual([{ text: 'HelXYp', notice: DELETED }, undefined, 'HelXYp'])
  })

  async function deletedWhileConnected(type: (window: SessionWindow) => void, live: string[] = ['Live'], held = '') {
    const window = await sessionWindow()
    const socket = server.socket()
    socket.status = 'disconnected'
    type(window)
    socket.queue.length = 0
    socket.status = 'connected'
    const prior = await savedAndLocked(window)
    held && window.type(held)
    server.set(room(), ...live)
    server.unlock(room(), { saved: prior, notice: 'Deleted by Bob', deleted: true })
    await window.settle()
    return window
  }

  test('for a window that stayed connected through the Delete, Keep mine puts in only its own typing, so the room ends with the live text and only that window\'s words', async () => {
    const window = await deletedWhileConnected(typing => typing.type(' mine', 5))
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()

    expect([shown, writersOf(window.doc(), 'mine'), window.text()]).toEqual([{ text: 'Live mine', notice: 'Deleted by Bob' }, [window.doc().clientID], 'Live mine'])
  })

  test('for a window that stayed connected through the Delete, keys it held through the lock go in with its own typing', async () => {
    const window = await deletedWhileConnected(typing => typing.type(' mine', 5), ['Live'], 'held ')
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()

    expect([shown, window.text()]).toEqual([{ text: 'held Live mine', notice: 'Deleted by Bob' }, 'held Live mine'])
  })

  test('for a window that stayed connected through the Delete, with some of its typing in a paragraph the Delete removed, offers Use theirs and Copy only', async () => {
    server.room(room()).owner.set(D(P('Hello'), P('Second')), 'seed')
    const window = await deletedWhileConnected((typing) => {
      lineIn(typing.doc()).insert(5, ' mine')
      lineIn(typing.doc(), 1).insert(6, ' more')
    }, ['Hello'])

    await window.session.keepMine()

    expect([window.session.conflict.value, sent(window, 'start')]).toEqual([{ text: 'Hello mine Second more', notice: 'Deleted by Bob', keepless: true }, []])
  })

  const typedThenErased = (typing: SessionWindow) => {
    typing.type(' mine', 5)
    lineIn(typing.doc()).delete(5, 5)
  }

  test('for a window that stayed connected through the Delete, own typing it erased again before any of it reached the room shows no message and sends nothing', async () => {
    const window = await deletedWhileConnected(typedThenErased)

    await window.session.keepMine()

    expect([window.session.conflict.value, sent(window, 'start')]).toEqual([undefined, []])
  })

  test('for a window that stayed connected through the Delete, with own typing it erased again before any of it reached the room, keys held through the lock are shown on the live text, and Keep mine puts in only those keys', async () => {
    const window = await deletedWhileConnected(typedThenErased, ['Live'], 'held ')
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()

    expect([shown, window.text()]).toEqual([{ text: 'held Live', notice: 'Deleted by Bob' }, 'held Live'])
  })

  test('keys held through a Delete that changed nothing are shown with the text they were typed onto, and Keep mine puts them in with the own typing the room never got', async () => {
    const window = await sessionWindow()
    unsent(window, ' mine', 5)
    const prior = await savedAndLocked(window)
    window.type('held ')
    server.unlock(room(), { saved: prior, notice: 'Deleted by Bob', deleted: true, changed: false })
    await window.settle()

    const shown = window.session.conflict.value
    await window.session.keepMine()
    await window.settle()

    expect([shown, window.text()]).toEqual([{ text: 'held Hello mine', notice: 'Deleted by Bob' }, 'held Hello mine'])
  })

  test('after a Delete its own tab ran, a window whose own typing never reached the room is shown its whole text with no notice, and Keep mine puts that typing onto the live text, so it makes the draft again', async () => {
    const window = await sessionWindow()
    const opId = await startedHere(window, 'delete')
    unsent(window, ' mine', 5)
    const prior = await savedAndLocked(window, opId)
    server.set(room(), 'Live')
    server.unlock(room(), { opId, saved: prior, notice: 'Deleted by Ann', deleted: true })
    await window.settle()
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.settle()

    expect([shown, window.text()]).toEqual([{ text: 'Hello mine' }, 'Live mine'])
  })

  test('closing the editor while a message with Use theirs and Copy only is open after the window is refused leaves the field saying so', async () => {
    server.room(room()).owner.set(D(P('Hello')), 'seed')
    const window = await away({ live: D(H('Live')) })
    const before = window.session.conflict.value?.keepless
    server.refuse(window.provider())
    await window.settle(2 * JOIN_MS)
    const cutOff = [window.session.refused.value, window.session.conflict.value?.keepless]

    window.session.disconnect()
    await window.settle()

    expect([before, cutOff, window.failure()]).toEqual([true, [true, true], REFUSED_MESSAGE])
  })

  test.each([
    ['is refused', (window: SessionWindow) => server.refuse(window.provider()), REFUSED_MESSAGE],
    ['can no longer reach the server', () => {
      server.answer.dropJoins = 2
      server.socket().drop()
      server.socket().back()
    }, UNREACHABLE_MESSAGE],
  ])('closing a message with Use theirs and Copy only after the window %s leaves the field saying so', async (_, cut, message) => {
    server.room(room()).owner.set(D(P('Hello')), 'seed')
    const window = await away({ live: D(H('Live')) })
    const before = window.session.conflict.value?.keepless
    cut(window)
    await window.settle(2 * JOIN_MS)
    const cutOff = [window.session.refused.value || window.session.unreachable.value, window.session.conflict.value?.keepless]

    window.session.useTheirs()
    await window.settle()

    expect([before, cutOff, window.calls.at(-1)]).toEqual([true, [true, true], ['failed', message]])
  })

  test('a "can\'t be reached" status that Use theirs puts back clears once the server is reached again', async () => {
    server.room(room()).owner.set(D(P('Hello')), 'seed')
    const window = await sessionWindow()
    server.socket().drop()
    window.type(' mine', 5)
    server.room(room()).owner.set(D(P('Theirs')), 'owner')
    server.state.ops++
    Object.assign(server.state, { notice: 'Restored by Bob', noticeOp: 'op-away', base: server.save(room()) })
    server.socket().back()
    await window.settle(HELLO_MS)
    server.answer.holdJoins = true
    server.socket().drop()
    server.socket().back()
    await window.settle(2 * JOIN_MS)
    const suppressed = [window.session.conflict.value?.keepless, window.session.unreachable.value, window.failure()]

    window.session.useTheirs()
    await window.settle()
    const putBack = window.failure()
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()

    expect([suppressed, putBack, window.session.unreachable.value, window.failure()]).toEqual([[undefined, true, undefined], UNREACHABLE_MESSAGE, false, undefined])
  })

  test('a "can\'t be reached" status that closing a message with Use theirs and Copy only puts back clears once the server is reached again', async () => {
    server.room(room()).owner.set(D(P('Hello')), 'seed')
    const window = await away({ live: D(H('Live')) })
    server.issuing.answers.push(...Array(6).fill(503))
    server.socket().drop()
    server.socket().back()
    await window.settle(2 * JOIN_MS)
    const cutOff = [window.session.unreachable.value, window.session.conflict.value?.keepless]

    window.session.useTheirs()
    await window.settle()
    const putBack = window.failure()
    await window.settle(60_000)

    expect([cutOff, putBack, window.session.unreachable.value, window.failure()]).toEqual([[true, true], UNREACHABLE_MESSAGE, false, undefined])
  })

  test('with some own typing in a paragraph the Delete removed, shows the window\'s own version with Use theirs and Copy only, and Keep mine sends nothing', async () => {
    server.room(room()).owner.set(D(P('Hello'), P('Second')), 'seed')
    const window = await away({
      live: D(H('Hello'), P('Second')),
      offline: (window) => {
        lineIn(window.doc()).insert(5, ' mine')
        lineIn(window.doc(), 1).insert(6, ' more')
      },
    })
    const shown = window.session.conflict.value

    await window.session.keepMine()
    await window.session.copy()

    expect([shown, sent(window, 'start'), window.calls.filter(([call]) => call === 'conflict'), window.copied, window.text()]).toEqual([{ text: 'Hello mine Second more', notice: DELETED, keepless: true }, [], [], ['Hello mine Second more'], 'Hello Second'])
  })

  test.each([
    ['a paragraph split, whose new paragraph holds the draft\'s words', (doc: Y.Doc) => doc.transact(() => {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('llo')])
      lineIn(doc).delete(2, 3)
      doc.getXmlFragment('default').insert(1, [paragraph])
    }), 'He llo'],
    ['an undo that brings back the draft\'s words', (doc: Y.Doc) => {
      const undo = new Y.UndoManager(doc.getXmlFragment('default'))
      lineIn(doc).delete(0, 5)
      undo.undo()
      undo.destroy()
    }, 'Hello'],
  ])('own typing from %s is never offered with Keep mine, only with Use theirs and Copy', async (_, offline, text) => {
    const window = await away({ offline: window => offline(window.doc()) })

    expect(window.session.conflict.value).toEqual({ text, notice: DELETED, keepless: true })
  })

  test('keys held through the lock and own typing that never reached the room are shown together on the live text, and Keep mine puts both in', async () => {
    const window = await sessionWindow()
    unsent(window, ' mine', 5)
    await savedAndLocked(window)
    window.type('held ')
    server.socket().drop()
    server.state.running = undefined
    deleteWhileAway(D(P('Live')))
    server.socket().back()
    await window.settle(HELLO_MS)
    const shown = window.session.conflict.value

    const during = window.text()
    await window.session.keepMine()
    await window.settle()

    expect([shown, during, server.text(room())]).toEqual([{ text: 'held Live mine', notice: DELETED }, 'Live', 'held Live mine'])
  })

  test.each([
    ['a paragraph the Delete kept', D(P('Live')), { text: 'Live mine', notice: DELETED }],
    ['a paragraph the Delete removed', D(H('Live')), { text: 'Hello mine', notice: DELETED, keepless: true }],
  ])('own typing that never reached the room, in %s, before a Delete whose edit never reached the window, is shown, never put in nor lost unshown', async (_, live, shown) => {
    const window = await sessionWindow()
    unsent(window, ' mine', 5)
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.room(room()).owner.set(live, 'owner')
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]

    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    await window.settle(COVER_MS + HELLO_MS)

    expect([window.session.conflict.value, window.text(), server.text(room())]).toEqual([shown, 'Live', 'Live'])
  })

  test('own typing that reached the room after the last save, removed by a Delete whose edit never reached the window, is shown with Use theirs and Copy only', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type(' mine', 5)
    await window.settle()
    server.lock(room())
    await window.settle()
    server.hold(window.provider())
    const before = server.save(room())
    server.room(room()).owner.set(D(H('Live')), 'owner')
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED }]

    server.unlock(room(), { saved: prior, prior: before, notice: DELETED, deleted: true })
    await window.settle(COVER_MS + HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([{ text: 'Hello mine', notice: DELETED, keepless: true }, 'Live'])
  })

  test('own typing next to words the window heard that the room lacks is shown with Use theirs and Copy only', async () => {
    const window = await away({
      offline: (window) => {
        const other = new Y.Doc()
        Y.applyUpdate(other, Y.encodeStateAsUpdate(window.doc()))
        lineIn(other).insert(5, ' theirs')
        Y.applyUpdate(window.doc(), Y.encodeStateAsUpdate(other, Y.encodeStateVector(window.doc())), window.builds.at(-1)!.join.provider)
        window.type(' mine', 12)
      },
    })

    expect(window.session.conflict.value).toEqual({ text: 'Hello theirs mine', notice: DELETED, keepless: true })
  })

  test('shown with Use theirs and Copy only, leaves the field\'s status as it was', async () => {
    server.room(room()).owner.set(D(P('Hello')), 'seed')
    const window = await away({ live: D(H('Live')) })

    expect([window.session.conflict.value?.keepless, window.calls.filter(([call]) => call === 'failed')]).toEqual([true, []])
  })

  test('own typing that reached the room after the Delete\'s cut save, from a join that ended before the unlock, is shown with Keep mine once the owner\'s hello names that Delete and its save', async () => {
    const window = await sessionWindow()
    const cut = server.save(room())
    window.type(' mine', 5)
    await window.settle()
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.room(room()).owner.set(D(P('Hello')), 'owner')
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED, saved: Y.encodeStateVector(Y.decodeSnapshot(cut).sv) }]
    Object.assign(server.state, { notice: DELETED, noticeOp: 'op-1', base: server.save(room()) })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([{ text: 'Hello mine', notice: DELETED }, 'Hello'])
  })

  function removedBy(edit: () => void) {
    const owner = server.room(room()).owner
    const was = Y.snapshot(owner.doc).ds
    edit()
    return Y.encodeSnapshot(Y.createSnapshot(minus(Y.snapshot(owner.doc).ds, was), new Map()))
  }

  function unheardDeletes(...deletes: { saved: Uint8Array, removed: Uint8Array }[]) {
    server.state.deletes = deletes.map((one, at) => ({ ops: server.state.ops + at, opId: `op-${at + 1}`, notice: DELETED, saved: Y.encodeStateVector(Y.decodeSnapshot(one.saved).sv), removed: one.removed }))
    server.state.ops += deletes.length - 1
    Object.assign(server.state, { running: undefined, notice: DELETED, noticeOp: `op-${deletes.length}`, base: server.save(room()) })
  }

  async function typedThenDropped(type: (window: SessionWindow) => void) {
    const window = await sessionWindow()
    const cut = server.save(room())
    const socket = server.socket()
    socket.status = 'disconnected'
    type(window)
    socket.queue.length = 0
    socket.status = 'connected'
    server.lock(room())
    await window.settle()
    socket.drop()
    const landed = () => Y.applyUpdate(server.room(room()).owner.doc, Y.encodeStateAsUpdate(window.doc(), Y.encodeStateVector(server.room(room()).owner.doc)), 'late')
    return { window, cut, landed }
  }

  const intoSecond = (window: SessionWindow) => ((window.doc().getXmlFragment('default').get(1) as Y.XmlElement).get(0) as Y.XmlText).insert(6, ' mine')

  test('own words that went into the live text after the Delete\'s edit, and that someone else erased, never withdraw Keep mine for the window\'s words still to go in', async () => {
    const { window, cut, landed } = await typedThenDropped(typing => typing.type(' mine', 5))
    const removed = removedBy(() => server.set(room(), 'Hello', 'There'))
    landed()
    server.set(room(), 'Hello', 'There')
    window.type('More ', 0)
    unheardDeletes({ saved: cut, removed })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([server.text(room()), window.session.conflict.value]).toEqual(['Hello There', { text: 'More Hello There', notice: DELETED }])
  })

  test('own words that went into a paragraph the Delete\'s edit removed, after it, are offered with Use theirs and Copy only', async () => {
    server.set(room(), 'Hello', 'Second')
    const { window, cut, landed } = await typedThenDropped(intoSecond)
    const removed = removedBy(() => server.set(room(), 'Hello'))
    landed()
    unheardDeletes({ saved: cut, removed })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([server.text(room()), window.session.conflict.value]).toEqual(['Hello', { text: 'Hello Second mine', notice: DELETED, keepless: true }])
  })

  test('with two Deletes unheard, own words the second one\'s edit removed before any save held them are offered with Use theirs and Copy only', async () => {
    server.set(room(), 'Hello', 'Second')
    const { window, cut, landed } = await typedThenDropped(intoSecond)
    const first = removedBy(() => server.set(room(), 'Hello', 'Second', 'There'))
    const second = server.save(room())
    landed()
    const removed = removedBy(() => server.set(room(), 'Live'))
    unheardDeletes({ saved: cut, removed: first }, { saved: second, removed })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect(window.session.conflict.value?.keepless).toBe(true)
  })

  test('with two Deletes unheard, own words the second one\'s cut save held go with its draft, though the first one\'s save never held them', async () => {
    server.set(room(), 'Hello', 'Second')
    const { window, cut, landed } = await typedThenDropped(intoSecond)
    const first = removedBy(() => server.set(room(), 'Hello', 'Second', 'There'))
    landed()
    const second = server.save(room())
    const removed = removedBy(() => server.set(room(), 'Live'))
    unheardDeletes({ saved: cut, removed: first }, { saved: second, removed })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.text()]).toEqual([undefined, 'Live'])
  })

  test('a rejoin whose owner\'s hello names no Delete, as after one the module refused, offers the window\'s unsent typing as after any op it never heard end, and Keep mine puts it in', async () => {
    const window = await sessionWindow()
    unsent(window, ' mine', 5)
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.state.running = undefined
    Object.assign(server.state, { base: server.save(room()) })

    server.socket().back()
    await window.settle(COVER_MS + HELLO_MS)
    const shown = window.session.conflict.value
    const during = window.text()
    await window.session.keepMine()
    await window.settle()

    expect([shown, during, server.text(room())]).toEqual([{ text: 'Hello mine' }, 'Hello', 'Hello mine'])
  })

  test.each([
    ['Use theirs', (window: SessionWindow) => window.session.useTheirs()],
    ['closing the editor', (window: SessionWindow) => window.session.disconnect()],
  ])('%s on a message offering only Use theirs and Copy leaves the field\'s status with no failure', async (_case, close) => {
    server.room(room()).owner.set(D(P('Hello')), 'seed')
    const window = await away({ live: D(H('Live')) })

    await close(window)

    expect([window.calls.filter(([call]) => call === 'failed'), window.failure()]).toEqual([[], undefined])
  })

  test('own typing the Delete\'s cut save held goes with the deleted draft, with only the Delete\'s notice, though the window never heard that save', async () => {
    const window = await sessionWindow()
    window.type(' mine', 5)
    await window.settle()
    const cut = server.save(room())
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.state.running = undefined
    server.room(room()).owner.set(D(P('Live')), 'owner')
    server.state.deletes = [{ ops: server.state.ops, opId: 'op-1', notice: DELETED, saved: Y.encodeStateVector(Y.decodeSnapshot(cut).sv) }]
    Object.assign(server.state, { notice: DELETED, noticeOp: 'op-1', base: server.save(room()) })

    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.session.conflict.value, window.session.notice.value, window.text()]).toEqual([undefined, DELETED, 'Live'])
  })

  test('a rejoin whose owner\'s hello names a new history never puts the window\'s typing onto it as its own', async () => {
    const window = await sessionWindow()
    unsent(window, ' mine', 5)
    const prior = await savedAndLocked(window)
    server.hold(window.provider())
    server.room(room()).owner.set(D(P('Live')), 'owner')
    server.unlock(room(), { saved: prior, notice: DELETED, deleted: true })
    server.state.gen = 1
    await window.settle(COVER_MS + HELLO_MS)
    const shown = window.session.conflict.value?.keepless

    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room())]).toEqual([true, 'Live'])
  })

  test('Keep mine of own typing after a reconnect while its message is open names the editor IDs it was typed under, so it goes in with only that window\'s words', async () => {
    const window = await away()
    const shown = window.session.conflict.value
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)

    await window.session.keepMine()
    await window.settle()

    expect([shown, window.session.conflict.value, writersOf(owner(), 'mine'), server.text(room()), window.provider().tokens.at(-1)!.split(',').includes(pairFor(window.builds[0]!.join.doc.clientID))]).toEqual([{ text: 'Live mine', notice: DELETED }, undefined, [window.builds[0]!.join.doc.clientID], 'Live mine', true])
  })
})

describe('the conflict message', () => {
  async function conflicted() {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    const before = server.save(room())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior, prior: before, notice: 'Restored by Ann' })
    await window.settle()
    return window
  }

  test('Keep mine after others typed since puts its words onto the text as it is, overwriting nothing', async () => {
    const window = await conflicted()
    server.typeElsewhere(room(), ' later', 8)
    await window.settle()

    await window.session.keepMine()
    await window.settle()

    expect(server.text(room())).toEqual('mine Restored later')
  })

  test('Keep mine through the module\'s popover does the same', async () => {
    const window = await conflicted()

    await window.conflicts[0]!.keepMine()
    await window.settle()

    expect([window.session.conflict.value, server.text(room()), sent(window, 'start')]).toEqual([undefined, 'mine Restored', []])
  })

  test('Keep mine after keys typed during the lock puts them in with its words, and closes the message for good', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    window.type('held ')
    const before = server.save(room())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior, prior: before, notice: 'Restored by Ann' })
    await window.settle()
    const shown = window.session.conflict.value?.text
    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room()), window.session.conflict.value]).toEqual(['held mine Hello', 'held mine Restored', undefined])
  })

  test('Keep mine on the message a rejoin shows after a lock expired puts in the keys held', async () => {
    const window = await sessionWindow()
    server.state.base = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    window.type('held ')
    await window.settle(LOCK_EXPIRES_MS)
    const shown = window.session.conflict.value?.text

    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room())]).toEqual(['held mine Hello', 'held mine Hello'])
  })

  test('Keep mine on the message a rejoin shows after a lock expired makes what the keys held through it erased, once', async () => {
    const window = await sessionWindow()
    window.type('big ')
    await window.settle()
    server.state.base = server.save(room())
    window.type('mine ')
    await window.settle()
    window.ports.held.mockImplementation((copy: Y.Doc) => {
      const words = new Y.Doc()
      Y.applyUpdate(words, Y.encodeStateAsUpdate(copy))
      ;((words.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(5, 4)
      return { text: 'mine Hello', words, typed: true }
    })
    server.lock(room())
    window.type('held ')
    await window.settle(LOCK_EXPIRES_MS)
    const shown = window.session.conflict.value?.text

    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room()), window.text()]).toEqual(['mine Hello', 'mine Hello', 'mine Hello'])
  })

  test('Use theirs drops the message, changes nothing and sends nothing', async () => {
    const window = await conflicted()

    window.session.useTheirs()
    await window.settle()

    expect([window.session.conflict.value, sent(window, 'start'), window.text(), window.calls.slice(-2)]).toEqual([undefined, [], 'Restored', [['resolved'], ['saved']]])
  })

  test('words that reached the room before a rejoin showed them stay the window\'s own after Use theirs, so a later restore that removes them shows the message again', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    server.state.base = prior
    window.type('mine ')
    await window.settle()
    server.socket().drop()
    server.state.ops++
    server.socket().back()
    await window.settle()
    const first = [window.session.conflict.value?.text, window.text()]
    window.session.useTheirs()
    await window.settle()

    server.lock(room(), 'op-2')
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { opId: 'op-2', saved: prior, notice: 'Restored by Ann' })
    await window.settle()

    expect([first, window.session.conflict.value?.text]).toEqual([['mine Hello', 'mine Hello'], 'mine Hello'])
  })

  test('a rejoin\'s Use theirs over words the room never got leaves nothing of the window\'s own unsaved, so its next rejoin builds with no message', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    ;((window.doc().getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(5, 2)
    server.state.ops++
    server.socket().back()
    await window.settle()
    window.session.useTheirs()
    await window.settle()

    server.socket().drop()
    server.state.ops++
    server.socket().back()
    await window.settle()

    expect([window.session.conflict.value, window.text()]).toEqual([undefined, 'Hello'])
  })

  test('words the room took before it closed the join for an update it would not take stay the window\'s own after Use theirs, so a later restore that removes them shows the message again', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle()
    window.session.useTheirs()
    await window.settle()

    server.lock(room(), 'op-2')
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { opId: 'op-2', saved: prior, notice: 'Restored by Ann' })
    await window.settle()

    expect(window.session.conflict.value?.text).toBe('mine Hello')
  })

  test('words a refusal left in the room stay the window\'s own once it is let in again, so a later restore that removes them shows the message', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.refuse(window.provider())
    await window.settle()
    window.session.connect()
    await window.settle()

    server.lock(room(), 'op-2')
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { opId: 'op-2', saved: prior, notice: 'Restored by Ann' })
    await window.settle()

    expect(window.session.conflict.value?.text).toBe('mine Hello')
  })

  test('Copy copies the message\'s words and leaves it open', async () => {
    const window = await conflicted()

    await window.session.copy()

    expect([window.copied, window.session.conflict.value?.text]).toEqual([['mine Hello'], 'mine Hello'])
  })

  test('a message with Copy only sends nothing on Keep mine', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.refuse(window.provider())
    await window.settle()

    await window.session.keepMine()

    expect([window.session.conflict.value?.copyOnly, server.heard().filter(message => message.type === 'start')]).toEqual([true, []])
  })

  test('typing into the old doc a rejoin showed in the message never reaches the room', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('mine ')
    server.state.ops++
    server.socket().back()
    await window.settle()

    typeInto(window.builds[0]!.join.doc, 'late ')
    await window.settle()

    expect([window.session.conflict.value?.text, server.text(room())]).toEqual(['mine Hello', 'Hello'])
  })

  test('disconnecting with the message open drops it and sends nothing (a Known limit)', async () => {
    const window = await conflicted()
    const heard = server.heard().length

    window.session.disconnect()
    await window.settle()

    expect([window.session.conflict.value, server.heard().length - heard]).toEqual([undefined, 0])
  })

  test('a later op leaves an open message as it was', async () => {
    const window = await conflicted()
    const prior = server.save(room())
    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved: prior })
    await window.settle()

    expect(window.session.conflict.value?.text).toBe('mine Hello')
  })
})

describe('a window\'s unsaved words across its sessions in one tab', () => {
  const OTHER = '/component/2#html'

  async function remountedOffline(words: string, options: Parameters<typeof sessionWindow>[0] = {}) {
    const window = await sessionWindow(options)
    server.socket().drop()
    window.type(words)
    window.session.disconnect()
    return window
  }

  async function mountedOnline(options: Parameters<typeof sessionWindow>[0] = {}) {
    const window = await sessionWindow(options)
    server.socket().back()
    await window.settle()
    return window
  }

  test('1: a window\'s unsaved words come back after its field remounts, as after a Publish', async () => {
    await remountedOffline('offline ')

    const again = await mountedOnline()

    expect([again.text(), server.text(room()), again.session.conflict.value]).toEqual(['offline Hello', 'offline Hello', undefined])
  })

  test('1: a window\'s unsaved words come back to the person the server named when they were kept, whoever that is', async () => {
    server.issuing.user = BOB
    await remountedOffline('offline ')

    const again = await mountedOnline()

    expect([again.text(), server.text(room())]).toEqual(['offline Hello', 'offline Hello'])
  })

  test('2: a window\'s unsaved words come back after Edit live is turned on and off', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    window.alone.value = true
    await window.settle()
    window.alone.value = false
    await window.settle()

    server.socket().back()
    await window.settle()

    expect([window.text(), server.text(room()), window.session.conflict.value]).toEqual(['offline Hello', 'offline Hello', undefined])
  })

  test('3: a record with nothing unsaved isn\'t kept, so the next session builds at once, without waiting for the owner', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    await window.settle()
    window.session.disconnect()
    server.answer.hello = () => undefined

    const again = await sessionWindow()

    expect([again.builds.length, again.text()]).toEqual([1, 'mine Hello'])
  })

  test('4: another text\'s session never takes a window\'s record', async () => {
    await remountedOffline('offline ')

    const other = await mountedOnline({ text: OTHER })
    const again = await mountedOnline()

    expect([other.text(), server.text(room(0, OTHER)), again.text()]).toEqual(['Hello', 'Hello', 'offline Hello'])
  })

  test('5: a window\'s unsaved words are never offered to the next person to sign in on that tab', async () => {
    await remountedOffline('offline ')
    closeTabSocket()

    const next = await sessionWindow({ user: BOB })

    expect([next.text(), server.text(room()), next.session.conflict.value]).toEqual(['Hello', 'Hello', undefined])
  })

  test('5: a window\'s unsaved words go when its person signs out, so their next sign-in on that tab never gets them either', async () => {
    await remountedOffline('offline ')
    closeTabSocket()

    const next = await sessionWindow({ user: ANN })

    expect([next.text(), server.text(room())]).toEqual(['Hello', 'Hello'])
  })

  test('5: a window\'s unsaved words are never offered to someone else the tab finds signed in, though it never heard its person sign out', async () => {
    await remountedOffline('offline ')

    const next = await mountedOnline({ user: BOB })

    expect([next.text(), server.text(room())]).toEqual(['Hello', 'Hello'])
  })

  test('a record kept for one person is never offered after the cookie becomes another person\'s, even when the tab\'s auth still names the first', async () => {
    await remountedOffline('offline ')
    server.issuing.user = BOB

    const next = await mountedOnline()

    expect([next.text(), server.text(room()), next.session.conflict.value]).toEqual(['Hello', 'Hello', undefined])
  })

  test('a window whose cookie becomes another person\'s between joins never puts the first person\'s unsaved words into the room, and shows them no message', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    server.issuing.user = BOB

    server.socket().back()
    await window.settle()

    expect([window.text(), server.text(room()), window.session.conflict.value]).toEqual(['Hello', 'Hello', undefined])
  })

  test('every record kept for one person goes once a window on any text joins as another, so none is offered when the cookie names the first again', async () => {
    await remountedOffline('offline ')
    server.issuing.user = BOB
    await mountedOnline({ text: OTHER })
    server.issuing.user = ANN

    const again = await mountedOnline()

    expect([again.text(), server.text(room())]).toEqual(['Hello', 'Hello'])
  })

  test('every record kept for one person goes once a window that joined as them rejoins as another', async () => {
    await remountedOffline('offline ')
    const other = await mountedOnline({ text: OTHER })
    server.issuing.user = BOB
    server.socket().drop()
    server.socket().back()
    await other.settle()
    server.issuing.user = ANN

    const again = await mountedOnline()

    expect([again.text(), server.text(room())]).toEqual(['Hello', 'Hello'])
  })

  test('a session that takes the record its last join left names no ID whose words that record\'s last save holds', async () => {
    const window = await sessionWindow()
    window.type('one ')
    await window.settle()
    server.tell(room(), { type: 'saved', base: server.save(room()) })
    await window.settle()
    server.socket().drop()
    server.socket().back()
    await window.settle()
    const second = window.doc().clientID
    server.socket().drop()
    window.type('two ')
    window.alone.value = true
    await window.settle()
    window.alone.value = false
    await window.settle()

    server.socket().back()
    await window.settle()

    expect([window.provider().tokens.at(-1)!.split(',').map(pair => Number(pair.split('.')[0])), window.text()]).toEqual([[second + 1, second], 'two one Hello'])
  })

  test('a session rejoining after a join the room would not take keeps its own words, and leaves the tab\'s record for the next session', async () => {
    const window = await sessionWindow()
    await remountedOffline('offline ')
    server.socket().back()
    await window.settle()
    window.type('mine ')
    await window.settle()
    server.close(window.provider(), UNAPPLIED_REASON)
    await window.settle()
    const before = server.text(room())

    await mountedOnline()

    expect([before, server.text(room())]).toEqual(['mine Hello', 'offline mine Hello'])
  })

  test('6: two fields on one text in one tab each get their own unsaved words back after both remount', async () => {
    const one = await sessionWindow()
    const two = await sessionWindow()
    server.socket().drop()
    one.type('one ')
    two.type('two ')
    one.session.disconnect()
    two.session.disconnect()

    const three = await sessionWindow()
    const four = await mountedOnline()

    expect([server.text(room()).split(' ').sort(), three.text(), four.text(), three.session.conflict.value, four.session.conflict.value]).toEqual([['Hello', 'one', 'two'], server.text(room()), server.text(room()), undefined, undefined])
  })
})

test('the room name a window joins is its text\'s, with the site and the gen', async () => {
  const window = await sessionWindow({ text: TEXT })

  expect(window.join().name).toBe('site.test/component/1#html@0')
})

describe('an op whose edit, lock and unlock reach the window out of order', () => {
  async function typedThenEdited(text = 'Restored') {
    const window = await sessionWindow()
    const base = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.set(room(), text)
    await window.settle()
    return { window, base, prior }
  }

  test('an op\'s edit that reaches the window before its lock still shows the words it removed, and Keep mine puts them back', async () => {
    const { window, base, prior } = await typedThenEdited()
    server.lock(room())
    await window.settle()
    server.unlock(room(), { saved: base, prior, notice: 'Restored by Ann' })
    await window.settle()
    const shown = [window.text(), window.session.conflict.value?.text]
    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room())]).toEqual([['Restored', 'mine Hello'], 'mine Restored'])
  })

  test('a rejoin after an op\'s edit reached the window before its lock still shows the words that edit removed', async () => {
    const { window, base, prior } = await typedThenEdited()
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId: 'op-1', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.unlock(room(), { saved: base, prior })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Restored', 'mine Hello'])
  })

  test('words already answered with Use theirs never show the message again at a later op whose edit reached the window first', async () => {
    const window = await sessionWindow()
    const base = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room(), 'op-1')
    await window.settle()
    server.set(room(), 'Restored')
    server.unlock(room(), { opId: 'op-1', saved: base })
    await window.settle()
    const asked = window.session.conflict.value?.text
    window.session.useTheirs()
    const prior = server.save(room())
    server.set(room(), 'Again')
    await window.settle()
    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved: base, prior })
    await window.settle()

    expect([asked, window.text(), window.session.conflict.value]).toEqual(['mine Hello', 'Again', undefined])
  })

  test('an unlock whose lock never came, as one from an owner outranked before it locked, still shows the words its edit removed, leaving input and undo alone', async () => {
    const { window, base, prior } = await typedThenEdited('Gone')
    const unlocks = window.ports.unlockInput.mock.calls.length
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text, window.ports.unlockInput.mock.calls.length - unlocks, window.ports.clearUndo.mock.calls.length, window.session.locked.value]).toEqual(['Gone', 'mine Hello', 0, 0, false])
  })

  test('an unlock whose lock never came, heard while another op holds the lock, has its removed words shown at that op\'s unlock', async () => {
    const { window, base, prior } = await typedThenEdited('Gone')
    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()
    const during = [window.session.locked.value, window.session.conflict.value]
    server.unlock(room(), { opId: 'op-2', saved: base })
    await window.settle()

    expect([during, window.session.locked.value, window.session.conflict.value?.text]).toEqual([[true, undefined], false, 'mine Hello'])
  })

  test('seed 972: a Restore whose edit reached the window before its lock shows the words typed since the last save, and Keep mine puts in only those, onto the restored text', async () => {
    const window = await sessionWindow()
    window.type('saved ')
    await window.settle()
    const base = server.save(room())
    window.type('two ', 6)
    window.type('three ', 10)
    await window.settle()
    const prior = server.save(room())
    server.set(room(), 'Start')
    await window.settle()
    server.lock(room(), 'restore-1')
    await window.settle()
    server.unlock(room(), { opId: 'restore-1', saved: base, prior, notice: 'Restored by Ann' })
    await window.settle()
    const shown = [window.text(), window.session.conflict.value?.text, window.session.conflict.value?.notice]
    await window.session.keepMine()
    await window.settle()

    expect([shown, server.text(room())]).toEqual([['Start', 'saved two three Hello', 'Restored by Ann'], 'two three Start'])
  })

  test('an unlock whose lock never came for an op that changed nothing shows nothing', async () => {
    const { window, base, prior } = await typedThenEdited('Gone')
    server.unlock(room(), { opId: 'delete-old', saved: base, prior, changed: false })
    await window.settle()

    expect(window.session.conflict.value).toBeUndefined()
  })

  test('an unlock whose lock never came, still waiting for its edit when another op locks, has its removed words shown at that op\'s unlock, though that op\'s edit lacks them', async () => {
    const window = await sessionWindow()
    const base = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    const doc = server.room(room()).owner.doc
    const before = { sv: Y.encodeStateVector(doc), edit: Y.encodeStateAsUpdate(doc) }
    server.hold(window.provider())
    server.set(room(), 'Gone')
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()
    server.lock(room(), 'op-2')
    server.release(window.provider())
    await window.settle()
    server.tell(room(), { type: 'unlock', opId: 'op-2', ops: server.state.ops, changed: true, sv: before.sv, edit: before.edit, base, takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Gone', 'mine Hello'])
  })

  test('an unlock whose lock never came, heard while another op holds the lock, is still counted by the rejoin when the join ends before that op unlocks', async () => {
    const { window, base, prior } = await typedThenEdited('Gone')
    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId: 'op-2', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved: base })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Gone', 'mine Hello'])
  })

  test('words answered with Use theirs after an op whose edit reached the window first never show again when the window rejoins', async () => {
    const { window, base, prior } = await typedThenEdited()
    server.lock(room())
    await window.settle()
    server.unlock(room(), { saved: base, prior })
    await window.settle()
    const asked = window.session.conflict.value?.text
    window.session.useTheirs()
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([asked, window.text(), window.session.conflict.value]).toEqual(['mine Hello', 'Restored', undefined])
  })

  test('words answered with Use theirs after a rejoin showed them never show again at the next rejoin', async () => {
    const { window, base, prior } = await typedThenEdited()
    server.lock(room())
    await window.settle()
    server.socket().drop()
    server.answer.holdJoins = true
    server.socket().back()
    await window.settle()
    server.tell(room(), { type: 'lock', opId: 'op-1', until: Date.now() + 5000 })
    server.answer.holdJoins = false
    server.releaseJoins()
    await window.settle()
    server.unlock(room(), { saved: base, prior })
    await window.settle()
    const asked = window.session.conflict.value?.text
    window.session.useTheirs()
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([asked, window.text(), window.session.conflict.value]).toEqual(['mine Hello', 'Restored', undefined])
  })

  test('an unlock whose lock never came, heard while another op holds the lock, is judged by its own save, though that op\'s save holds the words', async () => {
    const { window, base, prior } = await typedThenEdited('Gone')
    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved: server.save(room()) })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Gone', 'mine Hello'])
  })

  test('an unlock whose lock never came, heard while another op holds a lock that expires after a save, has the rejoin judge it by its own save', async () => {
    const { window, base, prior } = await typedThenEdited('Gone')
    server.lock(room(), 'op-2')
    await window.settle()
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()
    const cut = server.save(room())
    server.state.base = cut
    server.tell(room(), { type: 'saved', base: cut })
    await window.settle(LOCK_EXPIRES_MS)
    await window.settle(HELLO_MS)

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Gone', 'mine Hello'])
  })

  test('an unlock whose lock never came, for an op that changed nothing, heard while a rejoin waits for the owner, still merges the window\'s words with no message', async () => {
    const window = await sessionWindow()
    server.socket().drop()
    window.type('offline ')
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle()
    server.unlock(room(), { opId: 'nothing', saved: server.save(room()), changed: false })
    await window.settle()
    server.tell(room(), hello(server.room(room()))!)
    await window.settle()

    expect([window.text(), window.session.conflict.value]).toEqual(['offline Hello', undefined])
  })

  test('an unlock whose lock never came and whose edit doesn\'t arrive in 2 s ends the join, and the rejoin shows the words that edit removed', async () => {
    const window = await sessionWindow()
    const first = window.join()
    const base = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.hold(window.provider())
    server.set(room(), 'Gone')
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle(COVER_MS + HELLO_MS)

    expect([first.ended, window.text(), window.session.conflict.value?.text]).toEqual([true, 'Gone', 'mine Hello'])
  })

  test('words typed after the op\'s last save, which its edit carries and removes, still show in the words to keep when that edit reached the window before its lock', async () => {
    const window = await sessionWindow()
    const base = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    window.type('more ')
    await window.settle()
    server.set(room(), 'Gone')
    await window.settle()
    server.lock(room())
    await window.settle()
    server.unlock(room(), { saved: base, prior })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Gone', 'more mine Hello'])
  })

  test('words a refusal took out, though its save holds them, still show when its edit reached the window before its lock', async () => {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    let takenOut: Y.Snapshot['ds'] | undefined
    server.room(room()).owner.doc.once('afterTransaction', (transaction: Y.Transaction) => takenOut = transaction.deleteSet)
    server.set(room(), 'Hello')
    await window.settle()
    const cut = server.save(room())
    server.lock(room())
    await window.settle()
    server.unlock(room(), { saved: cut, prior, takeOut: Y.encodeSnapshot(Y.createSnapshot(takenOut!, new Map())) })
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Hello', 'mine Hello'])
  })

  test('an unlock whose lock never came, still waiting for the rest of its edit when the connection drops, is counted by the rejoin, though a later save holds what it left', async () => {
    const window = await sessionWindow()
    const base = server.save(room())
    window.type('mine ')
    await window.settle()
    const prior = server.save(room())
    server.set(room(), 'Gone')
    await window.settle()
    server.hold(window.provider())
    server.set(room(), 'Gone again')
    server.unlock(room(), { opId: 'delete-old', saved: base, prior })
    await window.settle()
    server.state.base = server.save(room())
    server.socket().drop()
    server.socket().back()
    await window.settle(HELLO_MS)

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Gone again', 'mine Hello'])
  })

  async function refusedWhileRejoining() {
    const window = await sessionWindow()
    window.type('mine ')
    await window.settle()
    const saved = server.save(room())
    server.state.base = saved
    server.tell(room(), { type: 'saved', base: saved })
    await window.settle()
    server.socket().drop()
    let takenOut: Y.Snapshot['ds'] | undefined
    server.room(room()).owner.doc.once('afterTransaction', (transaction: Y.Transaction) => takenOut = transaction.deleteSet)
    server.set(room(), 'Hello')
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    server.socket().back()
    await window.settle()
    return { window, saved, hello, takeOut: Y.encodeSnapshot(Y.createSnapshot(takenOut!, new Map())) }
  }

  test('an unlock whose lock never came, heard while a rejoin waits for the owner, has the words its take-out removed shown, though its save holds them', async () => {
    const { window, saved, hello, takeOut } = await refusedWhileRejoining()
    server.unlock(room(), { opId: 'refusal', saved, prior: saved, takeOut })
    await window.settle()
    server.tell(room(), hello(server.room(room()))!)
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Hello', 'mine Hello'])
  })

  test('an unlock whose lock never came, heard while a rejoin waits for the owner and another op holds the lock, has the words its take-out removed shown at that op\'s unlock', async () => {
    const { window, saved, hello, takeOut } = await refusedWhileRejoining()
    server.tell(room(), { type: 'lock', opId: 'op-2', until: Date.now() + 5000 })
    await window.settle()
    server.unlock(room(), { opId: 'refusal', saved, prior: saved, takeOut })
    await window.settle()
    server.unlock(room(), { opId: 'op-2', saved })
    await window.settle()
    server.tell(room(), hello(server.room(room()))!)
    await window.settle()

    expect([window.text(), window.session.conflict.value?.text]).toEqual(['Hello', 'mine Hello'])
  })
})

describe('Keep mine as the window\'s typing', () => {
  const owner = () => server.room(room()).owner.doc

  async function conflicted() {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    const before = server.save(room())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior, prior: before, notice: 'Restored by Ann' })
    await window.settle()
    return window
  }

  test('Keep mine sends no start and takes no lock; the room holds the words at once and the next save is made as the keeper', async () => {
    const window = await conflicted()
    const locks = window.ports.lockInput.mock.calls.length
    const from: unknown[] = []
    owner().on('update', (_: Uint8Array, origin: unknown) => from.push(origin))

    await window.session.keepMine()
    const closed = window.session.conflict.value
    await window.settle()

    expect([closed, sent(window, 'start'), window.ports.lockInput.mock.calls.length - locks, window.session.locked.value, server.text(room()), window.text(), from.map(origin => origin === window.provider()), writersOf(owner(), 'mine')]).toEqual([undefined, [], 0, false, 'mine Restored', 'mine Restored', [true], [window.doc().clientID]])
  })

  test('Keep mine chosen while another op locks the text runs at its unlock, on the text it left, before the keys held through it', async () => {
    const window = await conflicted()
    server.lock(room(), 'op-2')
    await window.settle()

    await window.session.keepMine()
    window.type('held ')
    await window.settle()
    const during = [window.session.conflict.value, server.text(room())]
    const atUnlock: string[] = []
    window.ports.unlockInput.mockImplementationOnce((replay: boolean) => {
      atUnlock.push(window.text())
      window.input.locked = false
      replay && window.keys.splice(0).forEach(key => window.type(key))
    })
    const before = server.save(room())
    server.set(room(), 'Restored', 'Second')
    server.unlock(room(), { opId: 'op-2', saved: server.save(room()), prior: before })
    await window.settle()

    expect([during, atUnlock, window.text(), server.text(room())]).toEqual([[undefined, 'Restored'], ['mine Restored Second'], 'held mine Restored Second', 'held mine Restored Second'])
  })

  test('Keep mine on two messages while another op locks the text puts both back at its unlock', async () => {
    const window = await conflicted()
    const prior = server.save(room())
    window.type('again ')
    await window.settle()
    server.lock(room(), 'op-2')
    await window.settle()
    const before = server.save(room())
    server.set(room(), 'Restored')
    server.unlock(room(), { opId: 'op-2', saved: prior, prior: before, notice: 'Restored by Ann' })
    await window.settle()
    server.lock(room(), 'op-3')
    await window.settle()

    await window.session.keepMine()
    await window.settle()
    const second = window.session.conflict.value?.text
    await window.session.keepMine()
    await window.settle()
    server.unlock(room(), { opId: 'op-3', saved: server.save(room()), prior: server.save(room()) })
    await window.settle()

    expect([second, window.session.conflict.value, window.text(), server.text(room())]).toEqual(['again Restored', undefined, 'again mine Restored', 'again mine Restored'])
  })

  test('Keep mine on two messages while another op locks the text, neither able to go back in, shows them again in the order they came, behind the one open', async () => {
    const window = await conflicted()
    for (const [opId, typed] of [['op-2', 'again '], ['op-3', 'third ']]) {
      const prior = server.save(room())
      window.type(typed!)
      await window.settle()
      server.lock(room(), opId)
      await window.settle()
      const before = server.save(room())
      server.set(room(), 'Restored')
      server.unlock(room(), { opId, saved: prior, prior: before, notice: 'Restored by Ann' })
      await window.settle()
    }
    server.lock(room(), 'op-4')
    await window.settle()
    await window.session.keepMine()
    await window.session.keepMine()
    window.ports.keep.mockImplementation(() => false)
    server.unlock(room(), { opId: 'op-4', saved: server.save(room()), prior: server.save(room()) })
    await window.settle()
    const shown = [window.session.conflict.value?.text]
    window.session.useTheirs()
    shown.push(window.session.conflict.value?.text)
    window.session.useTheirs()
    shown.push(window.session.conflict.value?.text)

    expect(shown).toEqual(['third Restored', 'mine Hello', 'again Restored'])
  })

  test('Keep mine makes what the keys held through the lock erased, beside the words it puts back', async () => {
    const window = await sessionWindow()
    window.type('big ')
    await window.settle()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    window.ports.held.mockImplementationOnce((copy: Y.Doc) => {
      const words = new Y.Doc()
      Y.applyUpdate(words, Y.encodeStateAsUpdate(copy))
      ;((words.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(5, 4)
      return { text: 'mine Hello', words, typed: true }
    })
    const before = server.save(room())
    server.set(room(), 'big Hello')
    server.unlock(room(), { saved: prior, prior: before, notice: 'Restored by Ann' })
    await window.settle()

    await window.session.keepMine()
    await window.settle()

    expect([window.text(), server.text(room())]).toEqual(['mine Hello', 'mine Hello'])
  })

  test('Keep mine chosen while a rejoin waits for its hello runs once the rejoin is decided, against the fresh doc', async () => {
    const window = await conflicted()
    const hello = server.answer.hello
    server.answer.hello = () => undefined
    server.socket().drop()
    server.socket().back()
    await window.settle()

    await window.session.keepMine()
    await window.settle()
    const during = [server.text(room()), window.builds.length]
    server.answer.hello = hello
    server.tell(room(), hello(server.room(room()))!)
    await window.settle()

    expect([during, window.builds.length, server.text(room()), window.text(), writersOf(owner(), 'mine')]).toEqual([['Restored', 1], 2, 'mine Restored', 'mine Restored', [window.doc().clientID]])
  })

  test('Keep mine just before another op\'s lock reaches the window is saved by that op\'s save-first as the keeper', async () => {
    const window = await conflicted()

    await window.session.keepMine()
    server.lock(room(), 'op-2')
    await window.settle()
    const locked = sent(window, 'locked').at(-1) as Extract<ReturnType<typeof server.heard>[number], { type: 'locked' }>

    expect([Y.decodeStateVector(locked.sv).get(window.doc().clientID), server.text(room())]).toEqual([Y.getState(window.doc().store, window.doc().clientID), 'mine Restored'])
  })

  test('the keeper leaving before the next save is saved as them at once', async () => {
    const window = await conflicted()
    server.raw(window.provider(), JSON.stringify({ saved: { '@id': '/component/1' } }))
    await window.settle()
    const provider = window.provider()

    await window.session.keepMine()
    await window.settle()
    window.session.disconnect()
    const kept = [provider.destroyed, provider.attached]
    server.raw(provider, JSON.stringify({ saved: { '@id': '/component/1' } }))
    await window.settle()

    expect([kept, provider.destroyed, server.text(room())]).toEqual([[false, true], true, 'mine Restored'])
  })

  test('the keeper refused before the next save has Keep mine\'s words taken out and shown in their message', async () => {
    const window = await conflicted()
    await window.session.keepMine()
    await window.settle()

    server.refuse(window.provider())
    await window.settle()

    expect([window.session.conflict.value, window.failure()]).toEqual([{ text: 'mine Restored', copyOnly: true }, REFUSED_MESSAGE])
  })

  test('the words Keep mine put back are the window\'s own unsaved typing, so an op that removes them before a save shows them again', async () => {
    const window = await sessionWindow()
    const prior = server.save(room())
    window.type('mine ')
    await window.settle()
    server.lock(room())
    await window.settle()
    const first = server.save(room())
    server.set(room(), 'Restored')
    server.unlock(room(), { saved: prior, prior: first, notice: 'Restored by Ann' })
    await window.settle()
    await window.session.keepMine()
    await window.settle()
    const kept = server.text(room())
    server.lock(room(), 'op-2')
    await window.settle()
    const before = server.save(room())
    server.set(room(), 'Other')
    server.unlock(room(), { opId: 'op-2', saved: prior, prior: before, notice: 'Restored by Ann' })
    await window.settle()

    expect([kept, window.text(), window.session.conflict.value?.text]).toEqual(['mine Restored', 'Other', 'mine Restored'])
  })

  test('a connection dropped after Keep mine\'s transaction, before its update is sent, carries the words through the rejoin once, under the keeper\'s ID', async () => {
    const window = await conflicted()
    const socket = server.socket()
    socket.status = 'disconnected'
    await window.session.keepMine()
    const keeper = writersOf(window.join().doc, 'mine')
    socket.queue.length = 0
    socket.status = 'connected'
    const during = server.text(room())

    socket.drop()
    socket.back()
    await window.settle(HELLO_MS)

    expect([during, server.text(room()), window.text(), window.session.conflict.value, writersOf(owner(), 'mine')]).toEqual(['Restored', 'mine Restored', 'mine Restored', undefined, keeper])
  })

  test('a Keep mine that can\'t go in shows its message again at once with Copy and Use theirs only, the text unchanged', async () => {
    const window = await conflicted()
    server.room(room()).owner.set(D(H('Other')), 'owner')
    await window.settle()

    await window.session.keepMine()
    await window.settle()

    expect([window.session.conflict.value, server.text(room()), window.failure()]).toEqual([{ text: 'mine Hello', notice: 'Restored by Ann', keepless: true }, 'Other', undefined])
  })

  test('a Keep mine still waiting on a lock when the window is refused shows its words with Copy only', async () => {
    const window = await conflicted()
    server.lock(room(), 'op-2')
    await window.settle()
    await window.session.keepMine()

    server.refuse(window.provider())
    await window.settle()

    expect([window.session.conflict.value, server.text(room())]).toEqual([{ text: 'mine Hello', copyOnly: true }, 'Restored'])
  })

  test('Use theirs on the first message opens the queued one with Keep mine, and the field\'s status says nothing extra', async () => {
    const window = await conflicted()
    const prior = server.save(room())
    window.type('more ')
    await window.settle()
    server.lock(room(), 'op-2')
    await window.settle()
    const before = server.save(room())
    server.set(room(), 'Again')
    server.unlock(room(), { opId: 'op-2', saved: prior, prior: before })
    await window.settle()
    const first = window.session.conflict.value?.text

    window.session.useTheirs()
    const second = window.session.conflict.value
    const popover = window.popover()
    await popover!.keepMine()
    await window.settle()

    expect([first, second, popover?.value, window.calls.filter(call => call[0] === 'failed'), server.text(room())]).toEqual(['mine Hello', { text: 'more Restored' }, 'more Restored', [], 'more Again'])
  })
})

import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import type { Node } from '@tiptap/pm/model'
import { D, P, peer, place, saveOf } from '../../../test/utils/y-peers'
import type { Peer } from '../../../test/utils/y-peers'
import { afterOp } from './after-op'
import type { Lost } from './after-op'
import { copyOf } from './copy'
import { keepInto, shownOnto } from './keep-onto'
import type { Keeping } from './keep-onto'
import { ownChanges } from './own-changes'
import type { OwnChanges } from './own-changes'
import { rebase } from './rebase'
import { MAX_EDITOR_IDS } from './shared-text'

const FROM_ROOM = 'room'

interface Window extends Peer { own: OwnChanges, up: () => void, down: () => void }

function textWorld(...blocks: Node[]) {
  const room = peer(1, undefined, new Y.Doc({ gc: false }))
  room.set(D(...blocks), 'seed')
  let opIds = 9000

  function windowOn(clientID = 100, from: Y.Doc = room.doc, own?: OwnChanges): Window {
    const doc = new Y.Doc({ gc: false })
    doc.clientID = clientID
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(from), FROM_ROOM)
    const typed = peer(undefined, undefined, doc)
    const mine = ownChanges(doc, origin => origin === FROM_ROOM)
    own && mine.adopt(own)
    return {
      ...typed,
      own: mine,
      up: () => Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(room.doc)), 'window'),
      down: () => Y.applyUpdate(doc, Y.encodeStateAsUpdate(room.doc, Y.encodeStateVector(doc)), FROM_ROOM),
    }
  }

  function edit(node: Node, by = ++opIds) {
    const op = peer(by, Y.encodeStateAsUpdate(room.doc))
    op.set(node, 'op')
    Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(op.doc, Y.encodeStateVector(room.doc)), 'op')
    return op
  }

  function opOn(window: Window, node: Node, base: Uint8Array, held = (doc: Y.Doc) => doc): Lost {
    const copy = copyOf(window.doc)
    const prior = saveOf(room.doc)
    const atLock = Y.encodeStateVector(room.doc)
    edit(node)
    window.down()
    const ports = { lockInput: vi.fn(), held: (doc: Y.Doc) => ({ text: '', words: held(doc), typed: false }), unlockInput: vi.fn(), clearUndo: vi.fn(), focused: () => false, place }
    return afterOp({ copy, own: window.own, changed: true, sv: Y.encodeStateVector(room.doc), edit: Y.encodeStateAsUpdate(room.doc, atLock), base, prior, ports: ports as never })!
  }

  function keep(window: Window, keeping: Partial<Keeping>, named: Iterable<number> = [...window.own.clients, window.doc.clientID]) {
    const kept = keepInto(window.doc, keeping as Keeping, { place, mine: window.own.clients, named: new Set(named) })
    window.up()
    return kept
  }

  return { room, windowOn, edit, opOn, keep }
}

const stateOf = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc)
const same = (one: Uint8Array, other: Uint8Array) => one.length === other.length && one.every((byte, at) => byte === other[at])

function typeAt(doc: Y.Doc, block: number, at: number, words: string, clientID?: number) {
  const before = doc.clientID
  clientID && (doc.clientID = clientID)
  ;((doc.getXmlFragment('default').get(block) as Y.XmlElement).get(0) as Y.XmlText).insert(at, words)
  doc.clientID = before
}

describe('Keep mine as the window\'s own typing', () => {
  test('a Restore that removed part of a window\'s words: Keep mine puts back only the removed words, the rest once', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    window.set(D(P('Hello big')))
    window.up()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello big world')))
    window.up()
    const shown = world.opOn(window, D(P('Hello big'), P('Restored')), saved)
    const putBack: number[] = []
    window.doc.on('update', (update: Uint8Array) => putBack.push(...Y.decodeUpdate(update).structs.filter(struct => struct.id.client === window.doc.clientID).map(struct => struct.length)))

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text(), putBack]).toEqual([true, 'Hello big world Restored', 'Hello big world Restored', [' world'.length]])
  })

  test.each([[[0, 1]], [[1, 0]]])('two messages, one queued behind the other: Keep mine on each puts back each one\'s words once, in either order (%j)', (order) => {
    const world = textWorld(P('Alpha'), P('Beta'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Alpha one'), P('Beta two')))
    window.up()
    const first = world.opOn(window, D(P('Alpha'), P('Beta two')), saved)
    const second = world.opOn(window, D(P('Alpha'), P('Beta')), saved)
    const messages = [first, second]

    const kept = order.map(at => world.keep(window, messages[at]!))

    expect([kept, window.text(), world.room.text()]).toEqual([[true, true], 'Alpha one Beta two', 'Alpha one Beta two'])
  })

  test('a message queued before the first one\'s Keep mine keeps the words that Keep mine put back', () => {
    const world = textWorld(P('Alpha'), P('Beta'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Alpha one'), P('Beta two')))
    window.up()
    const first = world.opOn(window, D(P('Alpha'), P('Beta two')), saved)
    const second = world.opOn(window, D(P('Alpha'), P('Beta')), saved)
    world.keep(window, first)
    const putBack = (window.doc.store.clients.get(window.doc.clientID) ?? []).filter(struct => struct instanceof Y.Item && !struct.deleted).map(struct => struct.id)

    const kept = world.keep(window, second)
    const stillThere = putBack.map(id => !(Y.getItem(window.doc.store, id) as Y.Item).deleted)

    expect([kept, stillThere, window.text()]).toEqual([true, putBack.map(() => true), 'Alpha one Beta two'])
  })

  test('a Delete between the message and Keep mine: words in paragraphs the live text keeps go in; words in paragraphs only the draft had offer Copy and Use theirs, and the draft stays gone', () => {
    const kept = (restored: Node) => {
      const world = textWorld(P('Alpha'), P('Draft only'))
      const window = world.windowOn()
      const saved = saveOf(world.room.doc)
      window.set(D(P('Alpha one'), P('Draft only two')))
      window.up()
      const shown = world.opOn(window, restored, saved)
      world.edit(D(P('Alpha')))
      window.down()
      const before = stateOf(window.doc)
      return [world.keep(window, shown), window.text(), same(before, stateOf(window.doc))]
    }

    expect([kept(D(P('Alpha'), P('Draft only two'))), kept(D(P('Alpha one'), P('Draft only')))]).toEqual([[true, 'Alpha one', false], [false, 'Alpha', true]])
  })

  test('keys held through a lock go in with the words, from the words\' copy, at their place', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world')))
    window.up()
    const withKeys = (doc: Y.Doc) => {
      const words = copyOf(doc)
      typeAt(words, 0, 'Hello'.length, ' there', 555)
      return words
    }
    const shown = world.opOn(window, D(P('Hello')), saved, withKeys)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Hello there world', 'Hello there world'])
  })

  test('keys held through someone else\'s Delete go in onto the live text', () => {
    const world = textWorld(P('Live words'), P('Draft'))
    const window = world.windowOn()
    world.edit(D(P('Live words')))
    window.down()
    const copy = copyOf(window.doc)
    const shown = shownOnto(copy, Y.createDeleteSet())
    const words = copyOf(copy)
    typeAt(words, 0, 'Live'.length, ' kept', 555)
    const bob = world.windowOn(7001)
    typeAt(bob.doc, 0, 'Live words'.length, ' and Bob\'s')
    bob.up()
    window.down()

    const kept = world.keep(window, { words, onto: shown.onto })

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Live kept words and Bob\'s', 'Live kept words and Bob\'s'])
  })

  test('own typing the room never got goes in under its own IDs, and its late arrival changes nothing', () => {
    const world = textWorld(P('Live'), P('Draft'))
    const old = world.windowOn(100)
    old.set(D(P('Live mine'), P('Draft')))
    const late = Y.encodeStateAsUpdate(old.doc, Y.encodeStateVector(world.room.doc))
    world.edit(D(P('Live')))
    const fresh = world.windowOn(200, world.room.doc, old.own)
    const based = rebase({ last: old.doc, fresh: fresh.doc, own: fresh.own })
    const shown = shownOnto(based.onto, Y.createDeleteSet())

    const kept = world.keep(fresh, { ...shown, own: based.own })
    const after = stateOf(world.room.doc)
    Y.applyUpdate(world.room.doc, late, 'late')
    const writers = [...new Set(Y.decodeUpdate(Y.encodeStateAsUpdate(world.room.doc)).structs.filter(struct => struct instanceof Y.Item && !struct.deleted && (struct.content as { str?: string }).str?.includes('mine')).map(struct => struct.id.client))]

    expect([kept, fresh.text(), same(after, stateOf(world.room.doc)), writers]).toEqual([true, 'Live mine', true, [100]])
  })

  test('others\' typing and erasing after the message stay; a paragraph they removed makes Keep mine offer Copy and Use theirs and leaves the doc untouched', () => {
    const world = textWorld(P('Hello'), P('Other words'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world'), P('Other words')))
    window.up()
    const shown = world.opOn(window, D(P('Hello'), P('Other words')), saved)
    const bob = world.windowOn(7001)
    bob.set(D(P('Hello'), P('words by Bob')))
    bob.up()
    window.down()

    const kept = world.keep(window, shown)

    const gone = textWorld(P('Hello'), P('Other words'))
    const theirs = gone.windowOn()
    const at = saveOf(gone.room.doc)
    theirs.set(D(P('Hello world'), P('Other words')))
    theirs.up()
    const lost = gone.opOn(theirs, D(P('Hello'), P('Other words')), at)
    const carol = gone.windowOn(7002)
    carol.set(D(P('Other words')))
    carol.up()
    theirs.down()
    const before = stateOf(theirs.doc)

    expect([kept, window.text(), gone.keep(theirs, lost), same(before, stateOf(theirs.doc)), theirs.text()]).toEqual([true, 'Hello world words by Bob', false, true, 'Other words'])
  })

  test('an erasure an op wrote in again isn\'t erased again', () => {
    const world = textWorld(P('Bob'), P('Hello'))
    const window = world.windowOn()
    window.set(D(P(), P('Hello')))
    window.up()
    const saved = saveOf(world.room.doc)
    window.set(D(P(), P('Hello mine')))
    window.up()
    const shown = world.opOn(window, D(P('Bob'), P('Hello')), saved)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Bob Hello mine', 'Bob Hello mine'])
  })

  test('a text whose history was rebuilt offers Copy and Use theirs', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world')))
    window.up()
    const shown = world.opOn(window, D(P('Hello')), saved)
    const rebuilt = peer(2, undefined, new Y.Doc({ gc: false }))
    rebuilt.set(D(P('Hello')), 'seed')
    const fresh = world.windowOn(300, rebuilt.doc)
    const before = stateOf(fresh.doc)

    const kept = keepInto(fresh.doc, shown as Keeping, { place, mine: fresh.own.clients, named: new Set([300]) })

    expect([kept, same(before, stateOf(fresh.doc))]).toEqual([false, true])
  })

  test('more own editor IDs than a join may name offers Copy and Use theirs', () => {
    const keptUnder = (count: number) => {
      const world = textWorld(P('Live'))
      const old = world.windowOn(100)
      const ids = Array.from({ length: count }, (_, index) => 1000 + index)
      ids.forEach((id, index) => {
        old.doc.clientID = id
        old.doc.transact(() => typeAt(old.doc, 0, 'Live'.length + index, 'x'), 'typing')
      })
      const fresh = world.windowOn(200, world.room.doc, old.own)
      const based = rebase({ last: old.doc, fresh: fresh.doc, own: fresh.own })
      const shown = shownOnto(based.onto, Y.createDeleteSet())
      const named = [...ids].slice(0, MAX_EDITOR_IDS - 1)
      const before = stateOf(fresh.doc)
      const kept = world.keep(fresh, { ...shown, own: based.own }, [...named, 200])
      return [kept, kept || same(before, stateOf(fresh.doc))]
    }

    expect([keptUnder(MAX_EDITOR_IDS - 1), keptUnder(MAX_EDITOR_IDS)]).toEqual([[true, true], [false, true]])
  })

  test('words put back onto a rewritten paragraph that can\'t be placed go nowhere and the doc is unchanged', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world')))
    window.up()
    const shown = world.opOn(window, D(P('Hello')), saved)
    const rewriter = world.windowOn(7003)
    rewriter.doc.transact(() => {
      const fragment = rewriter.doc.getXmlFragment('default')
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('Hello')])
      fragment.delete(0, fragment.length)
      fragment.insert(0, [paragraph])
    })
    rewriter.up()
    window.down()
    const before = stateOf(window.doc)

    const kept = world.keep(window, shown)

    expect([kept, same(before, stateOf(window.doc)), window.text()]).toEqual([false, true, 'Hello'])
  })
})

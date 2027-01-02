import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import type { Node } from '@tiptap/pm/model'
import { B, D, P, fits, nodeOf, peer, saveOf } from '../../../test/utils/y-peers'
import type { Peer } from '../../../test/utils/y-peers'
import { afterOp } from './after-op'
import type { Lost } from './after-op'
import { copyOf, copyAt } from './copy'
import { minus } from './delete-sets'
import { KEEP_ORIGIN, keepInto, keysErasing, shownLost } from './keep-onto'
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

  function edit(change: Node | ((doc: Y.Doc) => void), by = ++opIds) {
    const op = peer(by, Y.encodeStateAsUpdate(room.doc))
    typeof change === 'function' ? op.doc.transact(() => change(op.doc), 'op') : op.set(change, 'op')
    Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(op.doc, Y.encodeStateVector(room.doc)), 'op')
    return op
  }

  function opOn(window: Window, node: Node | ((doc: Y.Doc) => void), base: Uint8Array, held = (doc: Y.Doc) => doc): Lost {
    const copy = copyOf(window.doc)
    const prior = saveOf(room.doc)
    const atLock = Y.encodeStateVector(room.doc)
    edit(node)
    window.down()
    const ports = { lockInput: vi.fn(), held: keysErasing((doc: Y.Doc) => ({ text: '', words: held(doc), typed: false })), unlockInput: vi.fn(), clearUndo: vi.fn(), focused: () => false }
    return afterOp({ copy, own: window.own, changed: true, sv: Y.encodeStateVector(room.doc), edit: Y.encodeStateAsUpdate(room.doc, atLock), base, prior, ports: ports as never })!
  }

  function keep(window: Window, keeping: Partial<Keeping>, named: Iterable<number> = [...window.own.clients, window.doc.clientID]) {
    const kept = keepInto(window.doc, keeping as Keeping, { fits, named: new Set(named) })
    window.up()
    return kept
  }

  return { room, windowOn, edit, opOn, keep }
}

const stateOf = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc)
const textOf = (doc: Y.Doc) => peer(undefined, undefined, doc).text()
const expectedOf = (live: Y.Doc, lost: Y.Snapshot['ds']) => textOf(copyAt(live, Y.createSnapshot(minus(Y.snapshot(live).ds, lost), Y.snapshot(live).sv)))

function textIn(doc: Y.Doc, block = 0) {
  return (doc.getXmlFragment('default').get(block) as Y.XmlElement).get(0) as Y.XmlText
}

function shownItems(doc: Y.Doc, skip: number) {
  return [...doc.store.clients].filter(([client]) => client !== skip).flatMap(([, structs]) => structs.filter((struct): struct is Y.Item => struct instanceof Y.Item && !struct.deleted && struct.content instanceof Y.ContentString).map(item => item.id))
}
const same = (one: Uint8Array, other: Uint8Array) => one.length === other.length && one.every((byte, at) => byte === other[at])

function typeAt(doc: Y.Doc, block: number, at: number, words: string, clientID?: number) {
  const before = doc.clientID
  clientID && (doc.clientID = clientID)
  ;((doc.getXmlFragment('default').get(block) as Y.XmlElement).get(0) as Y.XmlText).insert(at, words)
  doc.clientID = before
}

describe('Keep mine as the window\'s own typing', () => {
  test.each([
    ['I saw the dog', 6, 'the cat ', 'I saw ', 'I saw the cat '],
    ['I saw the dog', 10, 'cat the ', 'I saw ', 'I saw cat the '],
    ['One two', 3, ' mine', 'One', 'One mine'],
    ['A w12 w34', 6, 'w25 ', 'A ', 'A w25 '],
  ])('a Restore that removed the window\'s words with others\' beside them: Keep mine on \'%s\' puts back only its words, whole, where it typed them', (room, at, typed, restored, expected) => {
    const world = textWorld(P(room))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, at, typed)
    window.up()
    const shown = world.opOn(window, D(P(restored)), saved)
    const onto = expectedOf(window.doc, shown.lost!)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text(), onto]).toEqual([true, expected, expected, expected])
  })

  test('two lost runs in one paragraph: the room\'s words between keep their IDs, and someone typing between them at the same moment stays beside their neighbour', () => {
    const world = textWorld(P('A B C'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, 2, 'x')
    typeAt(window.doc, 0, 5, 'y')
    window.up()
    const shown = world.opOn(window, (doc) => {
      textIn(doc).delete(5, 1)
      textIn(doc).delete(2, 1)
    }, saved)
    const bob = world.windowOn(7001)
    typeAt(bob.doc, 0, 3, 'Q')
    const room = shownItems(window.doc, window.doc.clientID)

    const kept = world.keep(window, shown)
    bob.up()
    window.down()

    expect([kept, window.text(), shownItems(window.doc, window.doc.clientID).filter(id => room.some(was => Y.compareIDs(was, id))).length]).toEqual([true, 'A xBQ yC', room.length])
  })

  test('own words someone else erased after the message aren\'t put back', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, 5, ' big world')
    window.up()
    const shown = world.opOn(window, doc => textIn(doc).delete(9, 6), saved)
    const bob = world.windowOn(7001)
    textIn(bob.doc).delete(5, 4)
    bob.up()
    window.down()

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Hello world', 'Hello world'])
  })

  test('a lost own word inside bold room text goes in with the words\' marks, not its neighbour\'s', () => {
    const world = textWorld(P(B('boldtext')))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P(B('bold'), ' mine ', B('text'))))
    window.up()
    const shown = world.opOn(window, D(P(B('boldtext'))), saved)

    const kept = world.keep(window, shown)

    expect([kept, nodeOf(window.doc).toJSON(), nodeOf(world.room.doc).toJSON()]).toEqual([true, D(P(B('bold'), ' mine ', B('text'))).toJSON(), D(P(B('bold'), ' mine ', B('text'))).toJSON()])
  })

  test('a lost own bold on others\' words comes back on exactly those characters', () => {
    const world = textWorld(P('plain words here'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('plain ', B('words'), ' here')))
    window.up()
    const shown = world.opOn(window, D(P('plain words here')), saved)

    const kept = world.keep(window, shown)

    expect([kept, nodeOf(window.doc).toJSON()]).toEqual([true, D(P('plain ', B('words'), ' here')).toJSON()])
  })

  test('a lost own Enter puts back one paragraph, with the moved text once', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello there')))
    window.set(D(P('Hello'), P(' there')))
    window.up()
    const shown = world.opOn(window, D(P('Hello')), saved)

    const kept = world.keep(window, shown)

    expect([kept, nodeOf(window.doc).toJSON(), world.room.text()]).toEqual([true, D(P('Hello'), P(' there')).toJSON(), 'Hello  there'])
  })

  test('a lost own word inside a paragraph the op removed offers Copy and Use theirs, and nothing goes in', () => {
    const world = textWorld(P('Keep'), P('Gone'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 1, 4, ' mine')
    window.up()
    const shown = world.opOn(window, D(P('Keep')), saved)
    const before = stateOf(window.doc)

    const kept = world.keep(window, shown)

    expect([!!shown.lost, kept, same(before, stateOf(window.doc)), window.text()]).toEqual([true, false, true, 'Keep'])
  })

  test('words that no longer fit the schema where they\'d go offer Copy and Use theirs, and the doc is unchanged', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.doc.transact(() => window.doc.getXmlFragment('default').insert(1, [new Y.XmlText('stray')]))
    window.up()
    const shown = world.opOn(window, doc => doc.getXmlFragment('default').delete(1, 1), saved)
    const before = stateOf(window.doc)

    const kept = world.keep(window, shown)

    expect([!!shown.lost, kept, same(before, stateOf(window.doc))]).toEqual([true, false, true])
  })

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

  test('after Keep mine puts words into a long paragraph, a key typed later in that paragraph lands where the caret is', () => {
    const world = textWorld(P('ab'))
    const window = world.windowOn(100)
    const line = () => textIn(window.doc)
    Array.from({ length: 400 }, (_, at) => line().insert(Math.floor(line().length / 2), String.fromCharCode(97 + (at % 26))))
    window.up()
    const saved = saveOf(world.room.doc)
    line().insert(5, 'KEPT')
    window.up()
    const shown = world.opOn(window, doc => textIn(doc).delete(5, 4), saved)
    ;[300, 200, 350].forEach(at => line().insert(at, '_'))
    window.up()

    world.keep(window, shown)
    const text = line().toString()
    line().insert(301, '!')

    expect([text.slice(5, 9), line().toString()]).toEqual(['KEPT', `${text.slice(0, 301)}!${text.slice(301)}`])
  })

  test('after Keep mine the window still types under its own editor ID, and its kept words count as its own typing', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn(100)
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world')))
    window.up()
    const shown = world.opOn(window, D(P('Hello')), saved)

    world.keep(window, shown)
    typeAt(window.doc, 0, 0, 'Then ')

    expect([window.doc.clientID, window.own.pastBase(saveOf(world.room.doc)), window.text()]).toEqual([100, true, 'Then Hello world'])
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
      typeAt(words, 0, 'Hello'.length, ' there')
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
    const shown = shownLost(copy, Y.createDeleteSet())
    const words = copyOf(copy)
    typeAt(words, 0, 'Live'.length, ' kept')
    const bob = world.windowOn(7001)
    typeAt(bob.doc, 0, 'Live words'.length, ' and Bob\'s')
    bob.up()
    window.down()

    const kept = world.keep(window, { words, lost: shown.lost })

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Live kept words and Bob\'s', 'Live kept words and Bob\'s'])
  })

  test('a Keep mine whose own update, once in, sets off a change to the live text before its words go in puts in no words, so its message is shown again with Copy and Use theirs only', () => {
    const world = textWorld(P('Live'), P('Draft'))
    const old = world.windowOn(100)
    old.set(D(P('Live mine'), P('Draft')))
    world.edit(D(P('Live')))
    const fresh = world.windowOn(200, world.room.doc, old.own)
    const based = rebase({ last: old.doc, fresh: fresh.doc, own: fresh.own })
    const shown = shownLost(based.onto, Y.createDeleteSet())
    let changed = false
    fresh.doc.on('afterTransaction', (transaction: Y.Transaction) => {
      transaction.origin === KEEP_ORIGIN && !changed && (changed = true) && textIn(fresh.doc).insert(0, 'x')
    })
    const typed: string[] = []
    fresh.doc.on('afterTransaction', (transaction: Y.Transaction) => transaction.local && transaction.origin === KEEP_ORIGIN && typed.push(fresh.text()))

    const kept = world.keep(fresh, { ...shown, own: based.own })

    expect([kept, typed]).toEqual([false, []])
  })

  test('own typing the room never got goes in under its own IDs, and its late arrival changes nothing', () => {
    const world = textWorld(P('Live'), P('Draft'))
    const old = world.windowOn(100)
    old.set(D(P('Live mine'), P('Draft')))
    const late = Y.encodeStateAsUpdate(old.doc, Y.encodeStateVector(world.room.doc))
    world.edit(D(P('Live')))
    const fresh = world.windowOn(200, world.room.doc, old.own)
    const based = rebase({ last: old.doc, fresh: fresh.doc, own: fresh.own })
    const shown = shownLost(based.onto, Y.createDeleteSet())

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

  test.each([
    ['held keys made', true, 'Hello mine'],
    ['no held key made', false, 'Hello there mine'],
  ])('an erasure the message\'s words hold that the live text never had, %s, is made by Keep mine: %s', (_, byKeys, expected) => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    typeAt(window.doc, 0, 5, ' there')
    window.up()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, 11, ' mine')
    window.up()
    const shown = world.opOn(window, doc => textIn(doc).delete(11, 5), saved)
    const words = copyOf(shown.words)
    words.clientID = 7001
    textIn(words).delete(5, 6)
    const erased = minus(Y.snapshot(words).ds, Y.snapshot(shown.words).ds)

    const kept = world.keep(window, { ...shown, words, ...(byKeys && { erased }) })

    expect([kept, window.text(), world.room.text()]).toEqual([true, expected, expected])
  })

  test('keys held through a lock that press Enter split the paragraph once at Keep mine, its end never twice', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world')))
    window.up()
    const enter = (doc: Y.Doc) => {
      const words = copyOf(doc)
      peer(undefined, undefined, words).set(D(P('Hel'), P('lo world')))
      return words
    }
    const shown = world.opOn(window, D(P('Hello')), saved, enter)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Hel lo world', 'Hel lo world'])
  })

  test('keys held through a lock that erase a saved word beside the window\'s lost words erase it at Keep mine and put the lost words back', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    typeAt(window.doc, 0, 5, ' big')
    window.up()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, 9, ' mine')
    window.up()
    const backspace = (doc: Y.Doc) => {
      const words = copyOf(doc)
      textIn(words).delete(5, 4)
      return words
    }
    const shown = world.opOn(window, doc => textIn(doc).delete(9, 5), saved, backspace)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'Hello mine', 'Hello mine'])
  })

  test.each([
    ['its end on letters a change kept from another word, goes after that word', 'w2 w7', 5, ' w9', 'w8 w9'],
    ['its start on letters a change kept from another word, goes before that word', 'w2 w5', 3, 'w9 ', 'w9 w8'],
  ])('a lost word put back with %s', (_, room, at, typed, expected) => {
    const world = textWorld(P(room))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, at, typed)
    window.up()
    const shown = world.opOn(window, D(P('w8')), saved)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, expected, expected])
  })

  const heldAt = (at: number, text: string) => (doc: Y.Doc) => {
    const words = copyOf(doc)
    textIn(words).insert(at, text)
    return words
  }

  test.each([
    ['a typo fixed inside it', 'the cat', (x: Y.XmlText) => {
      x.insert(4, 'bix')
      x.delete(6, 1)
      x.insert(6, 'g ')
    }, 4, undefined, 'the big cat'],
    ['part of it bold', 'the cat', (x: Y.XmlText) => {
      x.insert(4, 'bi')
      x.insert(6, 'g', { bold: true })
      x.insert(7, ' ')
    }, 4, undefined, 'the big cat'],
    ['a held space after it', 'the cat', (x: Y.XmlText) => x.insert(4, 'big'), 3, heldAt(7, ' '), 'the big cat'],
    ['held letters finishing it', 'the cat', (x: Y.XmlText) => x.insert(4, 'bi'), 2, heldAt(6, 'g '), 'the big cat'],
    ['CJK with a typo fixed', '猫が好き', (x: Y.XmlText) => {
      x.insert(2, '大x')
      x.delete(3, 1)
      x.insert(3, '変')
    }, 2, undefined, '猫が大変好き'],
  ])('a lost word mid sentence with %s goes back where it was typed', (_, room, typing, length, held, expected) => {
    const world = textWorld(P(room))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typing(textIn(window.doc))
    window.up()
    const shown = world.opOn(window, doc => textIn(doc).delete(room === '猫が好き' ? 2 : 4, length), saved, held)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, expected, expected])
  })

  test('a lost word with a typo fixed, its end on letters a change kept from another word, goes after that word', () => {
    const world = textWorld(P('w8'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    textIn(window.doc).insert(2, ' wx')
    textIn(window.doc).delete(4, 1)
    textIn(window.doc).insert(4, '9')
    window.up()
    const shown = world.opOn(window, (doc) => {
      textIn(doc).delete(1, textIn(doc).length - 1)
      textIn(doc).insert(1, '8')
    }, saved)

    const kept = world.keep(window, shown)

    expect([kept, window.text(), world.room.text()]).toEqual([true, 'w8 w9', 'w8 w9'])
  })

  test.each([
    ['its last letter', (x: Y.XmlText) => {
      x.insert(2, ' w')
      x.insert(4, '9', { bold: true })
    }, [{ insert: 'w8 w' }, { insert: '9', attributes: { bold: true } }]],
    ['all its letters', (x: Y.XmlText) => {
      x.insert(2, ' ')
      x.insert(3, 'w9', { bold: true })
    }, [{ insert: 'w8 ' }, { insert: 'w9', attributes: { bold: true } }]],
  ])('a lost word with %s bold, its end on letters a change kept from another word, goes after that word with its bold', (_, typing, expected) => {
    const world = textWorld(P('w8'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typing(textIn(window.doc))
    window.up()
    const shown = world.opOn(window, (doc) => {
      textIn(doc).delete(1, textIn(doc).length - 1)
      textIn(doc).insert(1, '8')
    }, saved)

    const kept = world.keep(window, shown)

    expect([kept, textIn(window.doc).toDelta(), textIn(world.room.doc).toDelta()]).toEqual([true, expected, expected])
  })

  const rewriting = (client: number, from: number, length: number, letter: string) => (doc: Y.Doc) => {
    const text = textIn(doc)
    let index = 0
    for (let item = text._start; item; item = item.right) {
      if (!item.deleted && !(item.content instanceof Y.ContentFormat)) {
        item.id.client === client ? text.delete(index, item.length) : index += item.length
      }
    }
    text.format(0, text.length, { bold: null })
    text.delete(from, length)
    text.insert(from, letter)
  }

  test.each([
    ['moved right, with the room words just after it bolded', 'w8 cat', (x: Y.XmlText) => {
      x.insert(2, ' w9')
      x.format(5, 4, { bold: true })
    }, [1, 1, '8'] as const, [{ insert: 'w8 w9' }, { insert: ' cat', attributes: { bold: true } }]],
    ['moved right, bolded together with the room words after it', 'w8 cat', (x: Y.XmlText) => {
      x.insert(2, ' w9')
      x.format(2, 7, { bold: true })
    }, [1, 1, '8'] as const, [{ insert: 'w8' }, { insert: ' w9 cat', attributes: { bold: true } }]],
    ['moved left, with the room words after the word it ran into bolded', 'w2 w5 cat', (x: Y.XmlText) => {
      x.insert(3, 'w9 ')
      x.format(8, 4, { bold: true })
    }, [1, 4, '8'] as const, [{ insert: 'w9 w8' }, { insert: ' cat', attributes: { bold: true } }]],
    ['in place, with the room letters after a letter the change rewrote bolded', 'w8 cat', (x: Y.XmlText) => {
      x.insert(0, 'w9 ')
      x.format(4, 5, { bold: true })
    }, [0, 1, 'w'] as const, [{ insert: 'w9 w' }, { insert: '8 cat', attributes: { bold: true } }]],
  ])('a kept stretch %s, keeps the window\'s bold on just the letters it bolded', (_, room, typing, [from, length, letter], expected) => {
    const world = textWorld(P(room))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typing(textIn(window.doc))
    window.up()
    const shown = world.opOn(window, rewriting(window.doc.clientID, from, length, letter), saved)

    const kept = world.keep(window, shown)

    expect([kept, textIn(window.doc).toDelta(), textIn(world.room.doc).toDelta()]).toEqual([true, expected, expected])
  })

  test.each([
    ['the last letter of a room word', 5, 't'],
    ['a letter inside a room word', 1, '8'],
  ])('a mark the window put only on %s that a change rewrote isn\'t kept: Keep mine puts the words back and the change\'s letter stays plain', (_, at, letter) => {
    const world = textWorld(P('w8 cat'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    textIn(window.doc).insert(6, ' w9', {})
    textIn(window.doc).format(at, 1, { bold: true })
    window.up()
    const shown = world.opOn(window, rewriting(window.doc.clientID, at, 1, letter), saved)

    const kept = world.keep(window, shown)

    expect([kept, textIn(window.doc).toDelta(), textIn(world.room.doc).toDelta()]).toEqual([true, [{ insert: 'w8 cat w9' }], [{ insert: 'w8 cat w9' }]])
  })

  test('letters typed inside a word a change rewrote offer Copy and Use theirs, and the doc is unchanged', () => {
    const world = textWorld(P('abcd'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    typeAt(window.doc, 0, 2, 'XY')
    window.up()
    const shown = world.opOn(window, D(P('abzd')), saved)
    const before = stateOf(window.doc)

    const kept = world.keep(window, shown)

    expect([kept, same(before, stateOf(window.doc)), window.text()]).toEqual([false, true, 'abzd'])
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

    const kept = keepInto(fresh.doc, shown as Keeping, { fits, named: new Set([300]) })

    expect([kept, same(before, stateOf(fresh.doc))]).toEqual([false, true])
  })

  test('a text whose history was rebuilt, where the window typed again under the same editor ID, offers Copy and Use theirs', () => {
    const world = textWorld(P('Hello'))
    const window = world.windowOn()
    const saved = saveOf(world.room.doc)
    window.set(D(P('Hello world')))
    window.up()
    const shown = world.opOn(window, D(P('Hello')), saved)
    const rebuilt = peer(2, undefined, new Y.Doc({ gc: false }))
    rebuilt.set(D(P('Hello')), 'seed')
    const fresh = world.windowOn(100, rebuilt.doc)
    fresh.set(D(P('Hello there and more')))
    const before = stateOf(fresh.doc)

    const kept = keepInto(fresh.doc, shown as Keeping, { fits, named: new Set([100]) })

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
      const shown = shownLost(based.onto, Y.createDeleteSet())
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

import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { Stopped } from '../owner/term'
import { createRoomEntry } from './room-entry'
import { forkOf } from './fork'
import { createTexts } from './text'

const texts = createTexts([])
const OWNER = { source: 'local' }

function world() {
  const term = { holds: true }
  const entry = createRoomEntry({
    term: {
      act: effect => term.holds ? effect() : undefined,
      check: () => {
        if (!term.holds) {
          throw new Stopped()
        }
      },
    },
    origin: OWNER,
  })
  const doc = new Y.Doc({ gc: false })
  const room = { doc }
  const changes: unknown[] = []
  doc.on('update', (_update: Uint8Array, origin: unknown) => changes.push(origin))
  const direct = { transact: async (change: (doc: Y.Doc) => void) => change(doc) }
  return { term, entry, doc, room, changes, direct }
}

function stateOf(html: string) {
  const doc = new Y.Doc({ gc: false })
  doc.transact(() => texts.replace(doc, html))
  return doc
}

const typed = (doc: Y.Doc, html: string) => doc.transact(() => texts.replace(doc, html))

describe('room entry', () => {
  test('a load\'s row goes into a room no server holds', async () => {
    const { entry, doc, changes, direct } = world()
    await entry.load(direct, Y.encodeStateAsUpdate(stateOf('<p>Row</p>')))

    expect([texts.toHtml(doc), changes]).toEqual(['<p>Row</p>', [OWNER]])
  })

  test('a load\'s row goes into a room that already holds all of it, changing nothing', async () => {
    const { entry, doc, changes, direct } = world()
    const row = stateOf('<p>Row</p>')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(row), 'peer')
    typed(doc, '<p>Row and more</p>')
    changes.length = 0
    await entry.load(direct, Y.encodeStateAsUpdate(row))

    expect([texts.toHtml(doc), changes]).toEqual(['<p>Row and more</p>', []])
  })

  test('a leaver\'s last typing goes into the room under the owner\'s origin', () => {
    const { entry, doc, room, changes } = world()
    const window = stateOf('<p>Bye</p>')
    entry.peer(room, Y.encodeStateAsUpdate(window))

    expect([texts.toHtml(doc), changes]).toEqual(['<p>Bye</p>', [OWNER]])
  })

  test('an op\'s edit and the API\'s cleaning go in as one change, and only over a state the room holds', () => {
    const { entry, doc, room, changes } = world()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(stateOf('<p>Start</p>')), 'peer')
    const fork = forkOf(doc)
    const from = Y.encodeStateVector(fork)
    typed(fork, '<p>Start evil words</p>')
    const edit = Y.encodeStateAsUpdate(fork, from)
    const sent = Y.encodeStateAsUpdate(fork)
    const beforeClean = Y.encodeStateVector(fork)
    typed(fork, '<p>Start words</p>')
    const clean = Y.encodeStateAsUpdate(fork, beforeClean)
    const elsewhere = stateOf('<p>Elsewhere</p>')
    changes.length = 0

    const apart = entry.landed(room, Y.mergeUpdates([sent, Y.encodeStateAsUpdate(elsewhere)]), [edit, clean])
    const afterApart = [texts.toHtml(doc), changes.length]
    const landed = entry.landed(room, sent, [edit, clean])

    expect([apart, afterApart, landed, texts.toHtml(doc), changes]).toEqual([false, ['<p>Start</p>', 0], true, '<p>Start words</p>', [OWNER]])
  })

  test('the API\'s cleaning of a save with no edit goes in only while the room holds what that save sent', () => {
    const { entry, doc, room, changes } = world()
    typed(doc, '<p>Start evil</p>')
    const sent = Y.encodeStateAsUpdate(doc)
    const fork = forkOf(doc)
    const from = Y.encodeStateVector(fork)
    typed(fork, '<p>Start</p>')
    const clean = Y.encodeStateAsUpdate(fork, from)
    changes.length = 0

    expect([entry.landed(room, Y.encodeStateAsUpdate(stateOf('<p>Other</p>')), [clean]), changes.length, entry.landed(room, sent, [clean]), texts.toHtml(doc), changes]).toEqual([false, 0, true, '<p>Start</p>', [OWNER]])
  })

  test('nothing goes into a room after its owner\'s term ended', async () => {
    const { term, entry, doc, room, changes, direct } = world()
    term.holds = false
    const update = Y.encodeStateAsUpdate(stateOf('<p>Late</p>'))
    await entry.load(direct, update)
    entry.peer(room, update)
    entry.edit(room, update)
    const landed = entry.landed(room, update, [update])
    let made = false
    const editing = () => entry.editIn(room, () => {
      made = true
    })

    expect(editing).toThrow(Stopped)
    expect([landed, texts.toHtml(doc), changes, made]).toEqual([false, texts.toHtml(new Y.Doc()), [], false])
  })

  test('an op\'s edit made in the room is one change under the owner\'s origin', () => {
    const { entry, doc, room, changes } = world()
    const made = entry.editIn(room, (transaction) => {
      texts.replace(transaction.doc, '<p>Edited</p>')
      return 'made'
    })

    expect([made, texts.toHtml(doc), changes]).toEqual(['made', '<p>Edited</p>', [OWNER]])
  })

  test('an op\'s take-out goes in with its edit as one change under the owner\'s origin, before the edit reads the room', () => {
    const { entry, doc, room, changes } = world()
    const takeOut = Y.encodeStateAsUpdate(stateOf('<p>Taken out</p>'))
    const read = entry.editIn(room, transaction => texts.toHtml(transaction.doc), takeOut)

    expect([read, texts.toHtml(doc), changes]).toEqual(['<p>Taken out</p>', '<p>Taken out</p>', [OWNER]])
  })
})

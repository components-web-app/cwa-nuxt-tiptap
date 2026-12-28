import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { changeOf, contributorsOf } from './contributors'
import type { Credits } from './contributors'

const ANN = '/_api/users/ann'
const BOB = '/_api/users/bob'
const ROOM = 1
const ANN_ID = 11
const BOB_ID = 12
const SERVER_ID = 99

function room() {
  const doc = new Y.Doc({ gc: false })
  doc.clientID = ROOM
  doc.getText('t').insert(0, 'alpha beta gamma')
  return doc
}

function as(doc: Y.Doc, client: number, change: (text: Y.Text) => void) {
  const id = doc.clientID
  doc.clientID = client
  const before = Y.snapshot(doc)
  let deleted = Y.createDeleteSet()
  doc.transact((transaction) => {
    change(doc.getText('t'))
    deleted = transaction.deleteSet
  })
  doc.clientID = id
  return { before, deleted }
}

const none: Credits = { authors: new Map(), deletes: [] }

describe('who a save names as having changed the text', () => {
  test('a save lists the user whose insert is still in it', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, ANN_ID, text => text.insert(5, ' new'))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map([[ANN_ID, ANN]]), deletes: [] })).toEqual({ users: [ANN], unexplained: 0 })
  })

  test('a save lists the user whose delete takes out text the saved version held', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    const { deleted } = as(doc, ANN_ID, text => text.delete(0, 6))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map(), deletes: [{ user: ANN, ds: deleted }] })).toEqual({ users: [ANN], unexplained: 0 })
  })

  test('typing taken back out before the save lists nobody', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, ANN_ID, text => text.insert(5, ' new'))
    const { deleted } = as(doc, BOB_ID, text => text.delete(5, 4))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map([[ANN_ID, ANN]]), deletes: [{ user: BOB, ds: deleted }] })).toEqual({ users: [], unexplained: 0 })
  })

  test('deleting text nobody had saved lists nobody', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, SERVER_ID, text => text.insert(0, 'unsaved '))
    const { deleted } = as(doc, BOB_ID, text => text.delete(0, 8))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map([[SERVER_ID, null]]), deletes: [{ user: BOB, ds: deleted }] })).toEqual({ users: [], unexplained: 0 })
  })

  test('the server\'s own edits list nobody', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    const { before } = as(doc, SERVER_ID, (text) => {
      text.delete(0, 6)
      text.insert(0, 'omega ')
    })
    const own = changeOf(before, Y.snapshot(doc))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map(own.clients.map(client => [client, null])), deletes: [{ user: null, ds: own.ds }] })).toEqual({ users: [], unexplained: 0 })
  })

  test('Keep mine\'s edit lists the person who chose it', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    const { before } = as(doc, SERVER_ID, (text) => {
      text.delete(6, 5)
      text.insert(6, 'kept ')
    })
    const kept = changeOf(before, Y.snapshot(doc))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map(kept.clients.map(client => [client, BOB])), deletes: [{ user: BOB, ds: kept.ds }] })).toEqual({ users: [BOB], unexplained: 0 })
  })

  test('a refused person is never listed, and their deletes count as explained', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, ANN_ID, text => text.insert(0, 'bad '))
    const { deleted } = as(doc, ANN_ID, text => text.delete(10, 5))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map([[ANN_ID, null]]), deletes: [{ user: null, ds: deleted }] })).toEqual({ users: [], unexplained: 0 })
  })

  test('several connections of one user list them once, in sorted order', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, BOB_ID, text => text.insert(0, 'b '))
    as(doc, 13, text => text.insert(0, 'b again '))
    const { deleted } = as(doc, ANN_ID, text => text.delete(text.length - 5, 5))
    const credits: Credits = { authors: new Map([[BOB_ID, BOB], [13, BOB], [ANN_ID, ANN]]), deletes: [{ user: ANN, ds: deleted }, { user: BOB, ds: deleted }] }

    expect(contributorsOf(base, Y.snapshot(doc), credits)).toEqual({ users: [ANN, BOB], unexplained: 0 })
  })

  test('a delete the saved version already held lists nobody, though its credit still stands', () => {
    const doc = room()
    const { deleted } = as(doc, ANN_ID, text => text.delete(0, 6))
    const base = Y.snapshot(doc)
    as(doc, BOB_ID, text => text.insert(0, 'new '))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map([[BOB_ID, BOB]]), deletes: [{ user: ANN, ds: deleted }] })).toEqual({ users: [BOB], unexplained: 0 })
  })

  test('each of two people on two servers who first took out the same saved word there is listed', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    const { deleted } = as(doc, ANN_ID, text => text.delete(0, 6))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map(), deletes: [{ user: ANN, ds: deleted }, { user: BOB, ds: deleted }] }).users).toEqual([ANN, BOB])
  })

  test('making a saved word bold lists who made it bold', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, ANN_ID, text => text.format(0, 5, { bold: true }))

    expect(contributorsOf(base, Y.snapshot(doc), { authors: new Map([[ANN_ID, ANN]]), deletes: [] })).toEqual({ users: [ANN], unexplained: 0 })
  })

  test('an insert under an editor ID no credit names is unexplained', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, ANN_ID, text => text.insert(0, 'new '))

    expect(contributorsOf(base, Y.snapshot(doc), none)).toEqual({ users: [], unexplained: 4 })
  })

  test('a delete of saved text that no credit covers is unexplained', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    as(doc, ANN_ID, text => text.delete(0, 6))

    expect(contributorsOf(base, Y.snapshot(doc), none)).toEqual({ users: [], unexplained: 6 })
  })

  test('a credit for typing the save doesn\'t hold lists nobody', () => {
    const doc = room()
    const base = Y.snapshot(doc)
    const now = Y.snapshot(doc)
    const later = room()
    const { deleted } = as(later, ANN_ID, (text) => {
      text.insert(0, 'later ')
      text.delete(6, 6)
    })

    expect(contributorsOf(base, now, { authors: new Map([[ANN_ID, ANN]]), deletes: [{ user: ANN, ds: deleted }] })).toEqual({ users: [], unexplained: 0 })
  })

  test('a change worked out from an update\'s delete set would explain others\' deletes, so changeOf uses snapshots', () => {
    const doc = room()
    as(doc, ANN_ID, text => text.delete(0, 6))
    const fork = new Y.Doc({ gc: false })
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(doc))
    const before = Y.snapshot(fork)
    const sv = Y.encodeStateVector(fork)
    as(fork, SERVER_ID, text => text.insert(0, 'own '))

    expect([Y.decodeUpdate(Y.encodeStateAsUpdate(fork, sv)).ds.clients.size, changeOf(before, Y.snapshot(fork))]).toEqual([1, { clients: [SERVER_ID], ds: Y.createDeleteSet() }])
  })
})

import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { copyOf } from './copy'

function typed() {
  const doc = new Y.Doc({ gc: false })
  doc.getText('t').insert(0, 'Hello world')
  const before = Y.snapshot(doc)
  doc.getText('t').delete(0, 6)
  return { doc, before }
}

test('a copy keeps every item its document deleted, so a snapshot from before the delete reads the same from the copy', () => {
  const { doc, before } = typed()

  const copy = copyOf(doc)

  expect([copy.getText('t').toString(), Y.createDocFromSnapshot(copy, before).getText('t').toString()]).toEqual(['world', 'Hello world'])
})

test('a copy keeps the items deleted in it, so a snapshot of it from before reads the same', () => {
  const { doc } = typed()
  const copy = copyOf(doc)
  const before = Y.snapshot(copy)

  copy.getText('t').delete(0, 5)

  expect([doc.getText('t').toString(), Y.createDocFromSnapshot(copy, before).getText('t').toString()]).toEqual(['world', 'world'])
})

test('a copy of a state holds that state and keeps every item it deleted', () => {
  const { doc, before } = typed()

  const copy = copyOf(Y.encodeStateAsUpdate(doc))

  expect([copy.getText('t').toString(), Y.createDocFromSnapshot(copy, before).getText('t').toString()]).toEqual(['world', 'Hello world'])
})

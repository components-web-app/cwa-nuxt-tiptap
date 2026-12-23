import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createTyping } from './typing'
import { TAKEN } from '../../co-editing/server-maps'

const by = (key: string) => ({ source: 'connection', connection: { context: { key } } })
const kept = (key: string) => ({ source: 'local', context: { key } })
const changed = (transaction: Y.Transaction, type: unknown) => [...transaction.changed.keys()].some(changedType => changedType === type)

function setUp() {
  const typing = createTyping<Y.Doc>()
  const text = () => {
    const doc = new Y.Doc()
    typing.watch(doc)
    return doc
  }
  const type = (doc: Y.Doc, origin: unknown, words: string, at = doc.getText('t').length) => doc.transact(() => doc.getText('t').insert(at, words), origin)
  return { typing, text, type }
}

describe('who typed in a text since it was last saved', () => {
  test('is everyone whose window or kept text changed it, the last to type first, and nobody for a change the server or another server made', () => {
    const { typing, text, type } = setUp()
    const doc = text()
    type(doc, by('a'), 'one ')
    type(doc, by('b'), 'two ')
    type(doc, kept('c'), 'three ')
    type(doc, { source: 'local' }, 'server ')
    type(doc, { source: 'redis' }, 'linked ')
    type(doc, by('a'), 'four ')

    expect(typing.typed(doc)).toEqual(['a', 'c', 'b'])
  })

  test('is nobody for a window that only sends what the text already holds, as when it joins', () => {
    const { typing, text, type } = setUp()
    const doc = text()
    type(doc, by('a'), 'one ')
    typing.saving(doc)()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(doc), by('b'))
    doc.transact(() => {}, by('c'))

    expect(typing.typed(doc)).toEqual([])
  })

  test('a save forgets the typing it carried, but not typing that came in while it was out', () => {
    const { typing, text, type } = setUp()
    const doc = text()
    type(doc, by('a'), 'one ')
    type(doc, by('b'), 'two ')
    const saved = typing.saving(doc)
    type(doc, by('b'), 'three ')
    saved()

    expect(typing.typed(doc)).toEqual(['b'])
  })
})

describe('the typing of somebody sent away', () => {
  test('is taken back out of each text, leaving what others typed and what was saved', () => {
    const { typing, text, type } = setUp()
    const [doc, other] = [text(), text()]
    type(doc, by('a'), 'saved ')
    typing.saving(doc)()
    type(doc, by('b'), 'theirs ')
    type(doc, by('a'), 'mine ', 0)
    type(other, by('a'), 'mine')
    typing.drop('a', doc)
    typing.drop('a', other)

    expect([doc.getText('t').toString(), other.getText('t').toString(), typing.typed(doc), typing.typed(other)]).toEqual(['saved theirs ', '', ['b'], []])
  })

  test('brings back what they erased since the last save', () => {
    const { typing, text, type } = setUp()
    const doc = text()
    type(doc, by('b'), 'keep this')
    typing.saving(doc)()
    doc.transact(() => doc.getText('t').delete(0, 5), by('a'))
    typing.drop('a', doc)

    expect(doc.getText('t').toString()).toBe('keep this')
  })
})

test('a text unloaded is forgotten, with all its typing', () => {
  const { typing, text, type } = setUp()
  const doc = text()
  type(doc, by('a'), 'one ')
  typing.forget(doc)

  expect([typing.typed(doc), typing.size()]).toEqual([[], 0])
})

describe('a window\'s typing while its text waits for an answer', () => {
  test('is taken back out at once, and is nobody\'s typing to save, while what the server or a kept text writes stays', () => {
    const typing = createTyping<Y.Doc>()
    const doc = new Y.Doc()
    let waiting = false
    typing.watch(doc, () => waiting)
    const type = (origin: unknown, words: string) => doc.transact(() => doc.getText('t').insert(doc.getText('t').length, words), origin)
    type(by('a'), 'before ')
    typing.saving(doc)()
    waiting = true
    type(by('a'), 'during ')
    type({ source: 'local' }, 'server ')
    type(kept('b'), 'kept ')
    const during = [doc.getText('t').toString(), typing.typed(doc)]
    waiting = false
    type(by('a'), 'after')

    expect([during, doc.getText('t').toString(), typing.typed(doc)]).toEqual([['before server kept ', ['b']], 'before server kept after', ['a', 'b']])
  })

  test('names the windows of the connection it came from, so only they are told', () => {
    const typing = createTyping<Y.Doc>()
    const doc = new Y.Doc()
    const from = by('a')
    typing.watch(doc, () => true, origin => origin === from ? [7, 8] : [])

    doc.transact(() => doc.getText('t').insert(0, 'typed'), from)

    expect(doc.getMap(TAKEN).get('windows')).toEqual([7, 8])
  })

  test('brings back what the window erased', () => {
    const typing = createTyping<Y.Doc>()
    const doc = new Y.Doc()
    typing.watch(doc, () => true)
    doc.getText('t').insert(0, 'keep this')
    doc.transact(() => doc.getText('t').delete(0, 5), by('a'))

    expect([doc.getText('t').toString(), typing.typed(doc)]).toEqual(['keep this', []])
  })

  test('takes it back in a transaction that also marks the server\'s own map, so no window reads it as someone\'s typing', () => {
    const typing = createTyping<Y.Doc>()
    const doc = new Y.Doc()
    typing.watch(doc, () => true)
    const taken: boolean[] = []
    doc.on('afterTransaction', (transaction: Y.Transaction) => {
      transaction.origin !== by('a').source && changed(transaction, doc.getText('t')) && taken.push(changed(transaction, doc.getMap(TAKEN)))
    })
    doc.transact(() => doc.getText('t').insert(0, 'typed'), by('a'))

    expect([doc.getText('t').toString(), taken.slice(1)]).toEqual(['', [true]])
  })

  test('takes a refused person\'s typing back out in transactions that mark the server\'s own map', () => {
    const typing = createTyping<Y.Doc>()
    const doc = new Y.Doc()
    typing.watch(doc)
    doc.transact(() => doc.getText('t').insert(0, 'typed'), by('a'))
    const marked: boolean[] = []
    doc.on('afterTransaction', (transaction: Y.Transaction) => marked.push(changed(transaction, doc.getMap(TAKEN))))

    typing.drop('a', doc)

    expect([doc.getText('t').toString(), marked]).toEqual(['', [true]])
  })
})

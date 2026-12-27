import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { applyUnlock, docOf, ROOM, texts } from '../../../../../test/utils/ops-core'
import { ready } from '../../../../../test/utils/ops-run'

const keepOf = (html: string, from: Uint8Array) => {
  const copy = docOf(from)
  copy.transact(() => texts.replace(copy, html))
  return { kind: 'keep' as const, room: ROOM, update: Y.encodeStateAsUpdate(copy) }
}

describe('keep mine', () => {
  test('puts the window\'s text back as an edit for everyone, saved as that person, with "X kept their version" (25)', async () => {
    const { world, unlocked } = ready({ servers: ['a', 'b'] })
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), applyUnlock(world.peers.get('a')!.doc, unlocked()!), world.saves.at(-1)?.holder, world.saves.at(-1)?.html, unlocked()?.notice]).toEqual([
      '<p>Mine</p>',
      '<p>Mine</p>',
      { server: 'b', conn: 'b-keeper' },
      '<p>Mine</p>',
      'Ann kept their version',
    ])
  })

  test.each(['outside', 'failed', 'unsaved'] as const)('a keep whose own save ends %s fails before its unlock, so its window shows its words again while the room still holds them', async (outcome) => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.saving = async input => input.html === world.room.saved.html ? 'nothing' : outcome
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.sent.flatMap(message => message.type === 'fail' || message.type === 'unlock' ? [[message.type, message.opId]] : [])]).toEqual(['<p>Mine</p>', [['fail', 'op-1'], ['unlock', 'op-1']]])
  })

  test.each(['saved', 'nothing'] as const)('a keep whose own save ends %s only unlocks', async (outcome) => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.saving = async input => input.html === world.room.saved.html ? 'nothing' : outcome
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect(world.sent.flatMap(message => message.type === 'fail' || message.type === 'unlock' ? [message.type] : [])).toEqual(['unlock'])
  })

  test('use theirs changes nothing: a window keeping the text the room already holds edits nothing and notices nobody (26)', async () => {
    const { world, unlocked } = ready()
    const before = Y.encodeStateVector(world.doc)
    world.start(keepOf('<p>Start</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([Y.encodeStateVector(world.doc), world.saves.length, world.writes.length, unlocked()?.notice, world.of('fail')]).toEqual([before, 1, 0, undefined, []])
  })
})

describe('refuse', () => {
  function refusing() {
    const made = ready({ servers: ['a', 'b'] })
    const { world } = made
    const [refused, other] = [world.peers.get('a')!, world.peers.get('b')!]
    refused.type('<p>Start</p><p>Refused words</p>')
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    other.type('<p>Start</p><p>Refused other words</p>')
    const copy = docOf(Y.encodeStateAsUpdate(world.doc))
    copy.transact(() => copy.getXmlFragment('default').delete(1, 1))
    const undo = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc))
    return { ...made, refused, other, undo }
  }

  test('removes that typist\'s unsaved changes, and words another window typed inside them, for everyone (27)', async () => {
    const { world, pipeline, unlocked, refused, undo } = refusing()
    pipeline.refuse('a1', [refused.doc.clientID], undo)
    await world.advance(2000)

    expect([world.html(), applyUnlock(world.peers.get('b')!.doc, unlocked()!), unlocked()?.notice, world.saves.length]).toEqual(['<p>Start</p>', '<p>Start</p>', 'Edit access removed', 0])
  })

  test('the window whose words a refuse took out is sent them in the prior, so it gets the conflict message, saved or not (27)', async () => {
    const { world, pipeline, unlocked, refused, undo } = refusing()
    pipeline.refuse('a1', [refused.doc.clientID], undo)
    await world.advance(2000)

    expect(texts.toHtml(Y.createDocFromSnapshot(world.doc, Y.decodeSnapshot(unlocked()!.prior)))).toBe('<p>Start</p><p>Refused other words</p>')
  })

  test('words another window typed outside the refused changes are kept, and saved with their own cookie', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    const [a, b] = [world.peers.get('a')!, world.peers.get('b')!]
    a.type('<p>Start</p><p>Refused</p>')
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    b.type('<p>Start kept</p><p>Refused</p>')
    const copy = docOf(Y.encodeStateAsUpdate(world.doc))
    copy.transact(() => copy.getXmlFragment('default').delete(1, 1))
    world.state.typist = { server: 'b', conn: 'b1' }
    pipeline.refuse('a1', [a.doc.clientID], Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc)))
    await world.advance(2000)

    expect([world.html(), world.saves.map(({ html, holder }) => [html, holder])]).toEqual(['<p>Start kept</p>', [['<p>Start kept</p>', { server: 'b', conn: 'b1' }]]])
  })

  test('a refused typist with no unsaved changes changes nothing and notices nobody', async () => {
    const { world, pipeline, unlocked } = ready()
    const before = Y.encodeStateVector(world.doc)
    pipeline.refuse('a1', [1], new Uint8Array())
    await world.advance(2000)

    expect([Y.encodeStateVector(world.doc), unlocked()?.notice, world.writes]).toEqual([before, undefined, []])
  })
})

import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { applyUnlock, deleteDraft, docOf, DRAFT, LIVE, restore, texts } from '../../../../../test/utils/ops-core'
import { ready } from '../../../../../test/utils/ops-run'

function onDraft() {
  const made = ready({ draft: DRAFT, html: '<p>Draft words</p>', servers: ['a', 'b'] })
  made.world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live</p>' })
  return made
}

const theirs = (draft: boolean, version: number, html: string) => ({ gone: false as const, iri: draft ? DRAFT : LIVE, draft, version, html, row: undefined, item: {} })

describe('delete draft', () => {
  test('puts the live version\'s text into the room as an edit, for everyone, with its notice (4)', async () => {
    const { world, unlocked } = onDraft()
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.done(opId, true, person)
    }
    world.start(deleteDraft())
    await world.advance(2000)

    expect([world.html(), applyUnlock(world.peers.get('b')!.doc, unlocked()!), world.room.target, unlocked()?.notice, world.writes.map(({ iri, forVersion, hash }) => [iri, forVersion, hash])]).toMatchObject([
      '<p>Live</p>',
      '<p>Live</p>',
      { iri: LIVE, draft: false, version: 4 },
      'Deleted by Ann',
      [[LIVE, 4, texts.hash('<p>Live</p>')]],
    ])
  })

  test('then the next first edit never brings back the deleted draft\'s text (54, the server\'s side)', async () => {
    const { world, unlocked } = onDraft()
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.done(opId, true, person)
    }
    world.start(deleteDraft())
    await world.advance(2000)
    const b = world.peers.get('b')!
    applyUnlock(b.doc, unlocked()!)
    b.type('<p>Live again</p>')

    expect([world.html(), texts.toHtml(docOf(world.writes[0]!.y)), world.room.target.iri]).toEqual(['<p>Live again</p>', '<p>Live</p>', LIVE])
  })
})

describe('restore', () => {
  const restoring = (world: ReturnType<typeof ready>['world'], iri: string) => {
    world.onGo = (opId, person) => {
      world.api.set(iri, { ...world.api.get(iri)!, version: world.api.get(iri)!.version + 1, html: '<p>Earlier</p>' })
      world.done(opId, true, person)
    }
  }

  test('puts the restored text into the room as an edit, for everyone, with its notice (5)', async () => {
    const { world, unlocked } = ready({ servers: ['a', 'b'] })
    restoring(world, LIVE)
    world.start(restore())
    await world.advance(2000)

    expect([world.html(), applyUnlock(world.peers.get('b')!.doc, unlocked()!), world.room.target.version, unlocked()?.notice]).toEqual(['<p>Earlier</p>', '<p>Earlier</p>', 2, 'Restored by Ann'])
  })

  test('a restore naming the published IRI restores the draft that is being edited', async () => {
    const { world } = onDraft()
    restoring(world, DRAFT)
    world.start(restore(LIVE))
    await world.advance(2000)

    expect([world.html(), world.room.target]).toMatchObject(['<p>Earlier</p>', { iri: DRAFT, version: 2 }])
  })

  test('a restore of the version that isn\'t being edited changes nothing in the room (6)', async () => {
    const { world, unlocked } = onDraft()
    restoring(world, LIVE)
    const before = Y.encodeStateVector(world.doc)
    world.start({ kind: 'restore', iri: DRAFT, targetIri: '/_/components/text-published' })
    await world.advance(2000)

    expect([Y.encodeStateVector(world.doc), world.retargets, world.writes, unlocked()?.notice]).toEqual([before, [], [], undefined])
  })
})

describe('outside', () => {
  test('a draft made elsewhere becomes the room\'s text as an edit, with "changed outside", and later saves go to the draft (7)', async () => {
    const { world, pipeline, unlocked } = ready()
    pipeline.outside(theirs(true, 1, '<p>Theirs</p>'))
    await world.advance(2000)

    expect([world.html(), unlocked()?.notice, world.room.target, world.writes.map(({ iri, forVersion }) => [iri, forVersion])]).toMatchObject([
      '<p>Theirs</p>',
      'Changed outside the editor (by Ann)',
      { iri: DRAFT, draft: true, publishable: true, version: 1 },
      [[DRAFT, 1]],
    ])
  })

  test('a connector write landing while windows are open replaces what they see (55, the server\'s side)', async () => {
    const { world, pipeline, unlocked } = ready({ servers: ['a', 'b'] })
    world.state.history = undefined
    pipeline.outside(theirs(false, 2, '<p>From the assistant</p>'))
    await world.advance(2000)

    expect([applyUnlock(world.peers.get('a')!.doc, unlocked()!), applyUnlock(world.peers.get('b')!.doc, unlocked()!), unlocked()?.notice]).toEqual(['<p>From the assistant</p>', '<p>From the assistant</p>', 'Changed outside the editor'])
  })

  test('a window whose unsaved words an outside write removed is sent what it needs to show them: they are past the base, in the prior, and gone after the edit (20, the server\'s side)', async () => {
    const { world, pipeline, unlocked } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start unsaved</p>')
    pipeline.outside(theirs(false, 2, '<p>Theirs</p>'))
    await world.advance(2000)
    const { base, prior } = unlocked()!
    const own = Y.decodeStateVector(Y.encodeStateVector(a.doc)).get(a.doc.clientID)!

    expect([
      (Y.decodeSnapshot(base).sv.get(a.doc.clientID) ?? 0) < own,
      texts.toHtml(Y.createDocFromSnapshot(world.doc, Y.decodeSnapshot(prior))),
      applyUnlock(a.doc, unlocked()!),
    ]).toEqual([true, '<p>Start unsaved</p>', '<p>Theirs</p>'])
  })
})

describe('gone', () => {
  test('locks, saves nothing, leaves the text, and notices everyone', async () => {
    const { world, pipeline, unlocked } = ready()
    const before = Y.encodeStateVector(world.doc)
    pipeline.gone()
    await world.advance(2000)

    expect([world.of('lock').length, world.saves, world.writes, Y.encodeStateVector(world.doc), unlocked()?.notice]).toEqual([1, [], [], before, 'Deleted'])
  })
})

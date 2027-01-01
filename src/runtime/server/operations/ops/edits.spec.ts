import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { applyUnlock, deleteDraft, docOf, DRAFT, LIVE, publish, restore, texts } from '../../../../../test/utils/ops-core'
import type { OpsWorld } from '../../../../../test/utils/ops-core'
import { ready } from '../../../../../test/utils/ops-run'
import { minus, rangesOf } from '../../../co-editing/delete-sets'

function onDraft() {
  const made = ready({ draft: DRAFT, html: '<p>Draft words</p>', servers: ['a', 'b'] })
  made.world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live</p>' })
  return made
}

function madeElsewhere(world: OpsWorld, html: string) {
  world.api.set(LIVE, { ...world.api.get(LIVE)!, draftResource: DRAFT })
  world.api.set(DRAFT, { draft: true, version: 1, html })
}

const theirs = (draft: boolean, version: number, html: string) => ({ gone: false as const, iri: draft ? DRAFT : LIVE, draft, version, html, row: undefined, item: {} })

describe('delete draft', () => {
  function deleting() {
    const made = onDraft()
    const atGo: number[] = []
    made.world.onGo = (opId, person) => {
      atGo.push(made.world.writes.length)
      made.world.api.delete(DRAFT)
      made.world.done(opId, true, person)
    }
    return { ...made, atGo }
  }

  test('writes the live version\'s row from the room before it asks for the delete', async () => {
    const { world, atGo } = deleting()
    world.peers.get('a')!.type('<p>Draft words typed</p>')
    world.saving = async () => 'nothing'
    world.start(deleteDraft())
    await world.advance(2000)

    expect([atGo, world.writes.map(({ iri, forVersion, html }) => [iri, forVersion, html]), texts.toHtml(docOf(world.writes[0]!.y))]).toEqual([
      [1],
      [[LIVE, 4, '<p>Draft words typed</p>'], [LIVE, 4, '<p>Live</p>']],
      '<p>Draft words typed</p>',
    ])
  })

  test.each(['refused', 'unknown'] as const)('whose live row write is %s never asks for the delete, and leaves the room and its target as they were', async (written) => {
    const { world, atGo } = deleting()
    world.core.writeRow = async () => written
    world.start(deleteDraft())
    await world.advance(2000)

    expect([atGo, world.of('go'), world.html(), world.room.target.iri, world.of('fail').length, world.core.deletes()]).toEqual([[], [], '<p>Draft words</p>', DRAFT, 1, []])
  })

  test('of a component that is gone never writes a row or asks for the delete', async () => {
    const { world, atGo } = deleting()
    world.api.delete(LIVE)
    world.start(deleteDraft())
    await world.advance(2000)

    expect([atGo, world.of('go'), world.writes, world.html(), world.of('fail').length]).toEqual([[], [], [], '<p>Draft words</p>', 1])
  })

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
      [[LIVE, 4, texts.hash('<p>Draft words</p>')], [LIVE, 4, texts.hash('<p>Live</p>')]],
    ])
  })

  test.each([['a line break', '<p>Live<br />text</p>'], ['a no-break space', '<p>Live\u00A0text</p>']])('of a live text the API stores in another form than the editor writes, as with %s, puts it into the room by writing only the live version\'s row, never its text, so no draft is made', async (_form, live) => {
    const { world, unlocked } = deleting()
    world.api.set(LIVE, { draft: false, version: 4, html: live })
    world.start(deleteDraft())
    await world.advance(2000)

    expect([world.saves.filter(({ input }) => input.html !== '<p>Draft words</p>'), world.writes.map(({ iri, forVersion, html }) => [iri, forVersion, html]), world.room.target, world.room.saved.html, unlocked()?.notice]).toMatchObject([
      [],
      [[LIVE, 4, '<p>Draft words</p>'], [LIVE, 4, live]],
      { iri: LIVE, draft: false, version: 4, html: live },
      live,
      'Deleted by Ann',
    ])
  })

  test('that deleted the draft says so in its unlock, and the pipeline keeps at which op count, which op it was and its notice, for the hellos after, so the tab that started it knows it as its own', async () => {
    const { world, unlocked } = deleting()
    world.start(deleteDraft(), { opId: 'tab-op' })
    await world.advance(2000)

    expect([unlocked()?.deleted, world.core.deletes(), unlocked()?.ops]).toEqual([true, [{ ops: unlocked()!.ops, opId: 'tab-op', notice: 'Deleted by Ann', saved: expect.any(Uint8Array), removed: expect.any(Uint8Array) }], 1])
  })

  test('is kept, with its notice, before it writes the live version\'s row and asks for the delete, so every row after holds it for a server that takes the text next', async () => {
    const { world, unlocked } = deleting()
    world.start(deleteDraft(), { opId: 'tab-op' })
    await world.advance(2000)
    const kept = { ops: unlocked()!.ops, opId: 'tab-op', saved: expect.any(Uint8Array) }

    expect(world.writes.map(({ deletes }) => deletes)).toEqual([[{ ...kept, notice: 'Deleted' }], [{ ...kept, notice: 'Deleted by Ann', removed: expect.any(Uint8Array) }]])
  })

  test('is kept with what its own edit removed, and nothing erased before it, in the row its save writes, so a window that never heard it end can tell those words from ones others erased', async () => {
    const { world } = deleting()
    world.peers.get('a')!.type('<p>Draft word</p>')
    world.start(deleteDraft(), { opId: 'tab-op' })
    await world.advance(2000)
    const [prior, after] = [world.writes[0]!, world.writes.at(-1)!].map(({ y }) => Y.snapshot(docOf(y)))
    const removed = after && world.writes.at(-1)?.deletes?.[0]?.removed

    expect([removed && Y.decodeSnapshot(removed).ds, world.core.deletes()[0]?.removed, texts.toHtml(docOf(world.writes[0]!.y))]).toEqual([minus(after!.ds, prior!.ds), removed, '<p>Draft word</p>'])
  })

  test('is named by the person the history names once the draft is deleted, never the last one to save it', async () => {
    const { world, unlocked } = onDraft()
    world.state.history = 'Ben'
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.state.history = 'Ann'
      world.done(opId, true, person)
    }
    world.start(deleteDraft(), { opId: 'tab-op' })
    await world.advance(2000)

    expect([unlocked()?.notice, world.core.deletes().map(({ notice }) => notice), world.writes.map(({ deletes }) => deletes?.map(({ notice }) => notice))]).toEqual(['Deleted by Ann', ['Deleted by Ann'], [['Deleted'], ['Deleted by Ann']]])
  })

  test.each([
    ['that holds the typing', false],
    ['that changed nothing, though the room holds typing past it', true],
  ])('is kept with the state its cut save held, %s, so a window that never heard it end can find its own words it removed', async (_case, nothing) => {
    const { world } = deleting()
    const before = Y.encodeStateVector(world.room.saved.snapshot.sv)
    world.peers.get('a')!.type('<p>Draft words typed</p>')
    nothing && (world.saving = async () => 'nothing')
    world.start(deleteDraft())
    await world.advance(2000)
    const cut = world.saves.find(({ input }) => input.html?.includes('typed'))

    expect(world.core.deletes().map(({ saved }) => saved)).toEqual([nothing ? before : Y.encodeStateVector(Y.decodeSnapshot(cut!.input.snapshot).sv)])
  })

  test.each([
    ['whose module delete failed', [], (world: OpsWorld) => {
      world.onGo = (opId, person) => world.done(opId, false, person)
    }],
    ['whose go went unanswered, so the draft may be gone,', ['op-1'], (world: OpsWorld) => {
      world.onGo = () => {}
    }],
    ['whose component went before its edit', ['op-1'], (world: OpsWorld) => {
      world.onGo = (opId, person) => {
        world.api.delete(DRAFT)
        world.api.delete(LIVE)
        world.done(opId, true, person)
      }
    }],
  ])('%s never says it deleted the draft, and names the Delete in its hello only if the draft may be gone', async (_case, named, arrange) => {
    const { world, unlocked } = onDraft()
    arrange(world)
    world.start(deleteDraft())
    await world.advance(40_000)

    expect([world.of('unlock').length, unlocked()?.deleted, world.core.deletes().map(({ opId }) => opId)]).toEqual([1, undefined, named])
  })

  test.each([
    ['the module refused', (world: OpsWorld) => {
      world.onGo = (opId, person) => world.done(opId, false, person)
    }],
    ['its live row write came back unknown', (world: OpsWorld) => {
      const write = world.core.writeRow
      world.core.writeRow = async () => {
        world.core.writeRow = write
        return 'unknown'
      }
    }],
  ])('a Delete %s writes the live version\'s row again, naming it undone', async (_case, arrange) => {
    const { world } = onDraft()
    arrange(world)
    world.start(deleteDraft())
    await world.advance(40_000)

    expect([world.writes.at(-1)?.iri, world.writes.at(-1)?.deletes?.map(({ opId, undone }) => [opId, !!undone]), world.core.deletes()]).toEqual([LIVE, [['op-1', true]], []])
  })

  test.each([
    ['once', 1, [LIVE, [['op-1', true]]], []],
    ['again', 2, [LIVE, [['op-1', false]]], ['undone unwritten']],
  ])('a refused Delete whose live row write naming it undone is refused %s reads the live version again and tries once more, and logs it when that fails too', async (_case, refusals, last, logged) => {
    const { world } = onDraft()
    world.onGo = (opId, person) => world.done(opId, false, person)
    const write = world.core.writeRow
    const fresh = world.core.fresh
    const reads: string[] = []
    let writes = 0
    let left = refusals
    world.core.fresh = (iri) => {
      reads.push(iri)
      return fresh(iri)
    }
    world.core.writeRow = async (...given) => {
      writes++
      return writes > 1 && left-- > 0 ? 'refused' : write(...given)
    }
    world.start(deleteDraft())
    await world.advance(40_000)

    expect([writes, reads.filter(iri => iri === LIVE).length, [world.writes.at(-1)?.iri, world.writes.at(-1)?.deletes?.map(({ opId, undone }) => [opId, !!undone])], world.logs.filter(({ event }) => event === 'undone unwritten').map(({ event }) => event)]).toEqual([3, 3, last, logged])
  })

  test('a refused Delete whose live version can\'t be read again to write its row naming it undone logs it', async () => {
    const { world } = onDraft()
    const fresh = world.core.fresh
    world.onGo = (opId, person) => {
      world.core.fresh = iri => iri === LIVE ? Promise.reject(new Error('read failed')) : fresh(iri)
      world.done(opId, false, person)
    }
    world.start(deleteDraft())
    await world.advance(40_000)

    expect(world.logs.filter(({ event }) => event === 'undone unwritten').map(({ fields }) => fields?.written)).toEqual(['failed'])
  })

  test('a Delete whose window says it failed after the API deleted the draft is still named', async () => {
    const { world } = onDraft()
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.done(opId, false, person)
    }
    world.start(deleteDraft())
    await world.advance(40_000)

    expect(world.core.deletes().map(({ opId }) => opId)).toEqual(['op-1'])
  })

  test('eight Deletes the module refused after one that ran still leave the one that ran named', async () => {
    const { world } = deleting()
    world.start(deleteDraft(), { opId: 'ran' })
    await world.advance(2000)
    world.onGo = (opId, person) => world.done(opId, false, person)
    for (const at of [1, 2, 3, 4, 5, 6, 7, 8]) {
      madeElsewhere(world, '<p>Draft again</p>')
      world.start(deleteDraft(), { opId: `refused-${at}` })
      await world.advance(40_000)
    }

    expect(world.core.deletes().map(({ opId }) => opId)).toEqual(['ran'])
  })

  test('a Publish or Restore after it keeps the op the draft was deleted at', async () => {
    const { world, unlocked } = deleting()
    world.start(deleteDraft())
    await world.advance(2000)
    const [at] = world.core.deletes()
    world.onGo = (opId, person) => world.done(opId, true, person)
    world.start(restore(), { opId: 'op-2' })
    await world.advance(2000)

    expect([unlocked()?.deleted, world.core.deletes(), unlocked()!.ops > at!.ops]).toEqual([undefined, [{ ops: at!.ops, opId: 'op-1', notice: 'Deleted by Ann', saved: expect.any(Uint8Array), removed: expect.any(Uint8Array) }], true])
  })

  test('the pipeline keeps the latest eight Deletes, oldest first, for the hellos after, so a window that missed a few hears of each', async () => {
    const { world } = deleting()
    for (const at of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      world.start(deleteDraft(), { opId: `delete-${at}` })
      await world.advance(2000)
    }

    expect([world.core.deletes().map(({ opId }) => opId), world.core.deletes().map(({ ops }) => ops)]).toEqual([[2, 3, 4, 5, 6, 7, 8, 9].map(at => `delete-${at}`), [2, 3, 4, 5, 6, 7, 8, 9]])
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

    expect([world.html(), texts.toHtml(docOf(world.writes.at(-1)!.y)), world.room.target.iri]).toEqual(['<p>Live again</p>', '<p>Live</p>', LIVE])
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

  test('a restore whose draft is deleted outside the editor before its edit puts the live text into the room, with the notice of a change from outside', async () => {
    const { world, unlocked } = onDraft()
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.done(opId, true, person)
    }
    world.start(restore(LIVE))
    await world.advance(2000)

    expect([world.html(), world.room.target, unlocked()?.notice]).toMatchObject(['<p>Live</p>', { iri: LIVE, draft: false, version: 4 }, 'Changed outside the editor (by Ann)'])
  })

  test('a restore of the published version being edited restores it even when a draft of it was made elsewhere meanwhile', async () => {
    const { world, unlocked } = ready({ servers: ['a', 'b'] })
    madeElsewhere(world, '<p>Theirs</p>')
    restoring(world, LIVE)
    world.start(restore())
    await world.advance(2000)

    expect([world.html(), world.room.target, unlocked()?.notice]).toMatchObject(['<p>Earlier</p>', { iri: LIVE, version: 2 }, 'Restored by Ann'])
  })

  test('a restore whose draft is deleted outside the editor and made again elsewhere before its edit puts the new draft into the room', async () => {
    const { world } = onDraft()
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.api.set(LIVE, { ...world.api.get(LIVE)!, draftResource: `${DRAFT}-again` })
      world.api.set(`${DRAFT}-again`, { draft: true, version: 1, html: '<p>Again</p>' })
      world.done(opId, true, person)
    }
    world.start(restore(LIVE))
    await world.advance(2000)

    expect([world.html(), world.room.target]).toMatchObject(['<p>Again</p>', { iri: `${DRAFT}-again`, draft: true, version: 1 }])
  })

  test('a restore whose draft and component are both deleted outside the editor before its edit changes nothing in the room', async () => {
    const { world, unlocked } = onDraft()
    const before = Y.encodeStateVector(world.doc)
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.api.delete(LIVE)
      world.done(opId, true, person)
    }
    world.start(restore(LIVE))
    await world.advance(2000)

    expect([Y.encodeStateVector(world.doc), world.retargets, unlocked()?.notice]).toEqual([before, [], undefined])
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

describe('every op', () => {
  test('has no record while it waits for its lock, and is ended only at its unlock', async () => {
    const { world } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(500)

    expect([world.of('lock').length, world.ran(), world.finished()]).toEqual([1, [], 0])
  })

  test('one that fails before its lock goes out is ended with nothing removed and the state saved when it took its count', async () => {
    const { world } = ready()
    const saved = Y.encodeStateVector(world.room.saved.snapshot.sv)
    const send = world.core.send
    world.core.send = (message) => {
      if (message.type === 'lock') {
        throw new Error('Connection is closed.')
      }
      send(message)
    }
    world.start(restore())
    await world.advance(500)

    expect([world.of('lock').length, world.ran(), world.finished()]).toEqual([0, [{ ops: 1, saved, removed: Y.encodeSnapshot(Y.emptySnapshot) }], 1])
  })

  test('is kept with what its edit removed before that edit\'s save, so the row the save writes holds it', async () => {
    const { world } = ready()
    const atSave: unknown[] = []
    const write = world.core.writeRow
    world.core.writeRow = async (target, y, html) => {
      atSave.push(world.ran().map(({ ops, removed }) => [ops, rangesOf(Y.decodeSnapshot(removed).ds).size > 0]))
      return write(target, y, html)
    }
    world.peers.get('a')!.type('<p>Start typed</p>')
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 2, html: '<p>Other</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(2000)

    expect(atSave).toEqual([[[1, true]]])
  })

  test('one whose save fails ends with a record of what it truly removed, not the edit it gave up', async () => {
    const { world } = ready()
    const atSave: boolean[] = []
    world.core.writeRow = async () => {
      atSave.push(world.ran().some(({ removed }) => rangesOf(Y.decodeSnapshot(removed).ds).size > 0))
      return 'refused' as const
    }
    world.peers.get('a')!.type('<p>Start typed</p>')
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 2, html: '<p>Other</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(2000)

    const restored = world.ran().find(({ ops }) => ops === 1)!

    expect([atSave[0], rangesOf(Y.decodeSnapshot(restored.removed).ds).size]).toEqual([true, 0])
  })

  test('keeps at its count the state its save held and what its edit removed, nothing for one that edits nothing', async () => {
    const { world, unlocked } = ready()
    world.peers.get('a')!.type('<p>Start typed</p>')
    world.start(publish())
    await world.advance(2000)
    const published = unlocked()!
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 2, html: '<p>Earlier</p>' })
      world.done(opId, true, person)
    }
    world.start(restore(), { opId: 'op-2' })
    await world.advance(2000)
    const restored = unlocked()!
    const removedBy = ({ edit, prior }: typeof restored) => Y.encodeSnapshot(Y.createSnapshot(minus(Y.decodeUpdate(edit).ds, Y.decodeSnapshot(prior).ds), new Map()))

    expect(world.ran()).toEqual([
      { ops: published.ops, saved: Y.encodeStateVector(Y.decodeSnapshot(published.base).sv), removed: Y.encodeSnapshot(Y.emptySnapshot) },
      { ops: restored.ops, saved: Y.encodeStateVector(Y.decodeSnapshot(restored.base).sv), removed: removedBy(restored) },
    ])
    expect(rangesOf(Y.decodeSnapshot(world.ran()[1]!.removed).ds).size).toBeGreaterThan(0)
  })
})

describe('outside', () => {
  test('a draft made elsewhere becomes the room\'s text as an edit, with "changed outside", and later saves go to the draft (7)', async () => {
    const { world, pipeline, unlocked } = ready()
    madeElsewhere(world, '<p>Theirs</p>')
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

  test('a write from outside the API stores in another form than the editor writes goes into the room by writing only its row, never its text again', async () => {
    const { world, pipeline, unlocked } = ready()
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>From<br />the API</p>' })
    pipeline.outside(theirs(false, 2, '<p>From<br />the API</p>'))
    await world.advance(2000)

    expect([world.html(), world.saves, world.writes.map(({ iri, forVersion, html }) => [iri, forVersion, html]), world.room.target, unlocked()?.notice]).toMatchObject([
      '<p>From<br>the API</p>',
      [],
      [[LIVE, 2, '<p>From<br />the API</p>']],
      { iri: LIVE, draft: false, version: 2 },
      'Changed outside the editor (by Ann)',
    ])
  })

  test.each([
    ['a write from outside', (world: OpsWorld, pipeline: ReturnType<typeof ready>['pipeline']) => pipeline.outside(theirs(false, 2, '<p>Start unsaved words again</p>'))],
    ['a Restore whose cut save the API left without that typing', (world: OpsWorld) => {
      world.saving = async () => 'nothing'
      world.onGo = (opId, person) => {
        world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 2, html: '<p>Start unsaved words again</p>' })
        world.done(opId, true, person)
      }
      world.start(restore())
    }],
  ])('%s that writes back some letters of typing past the op\'s save takes that typing out whole and types the new text under its own ID', async (_case, run) => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start unsaved words</p>')
    run(world, pipeline)
    await world.advance(2000)
    const typed = world.doc.store.clients.get(a.doc.clientID) ?? []

    expect([world.html(), typed.length > 0 && typed.every(item => item.deleted)]).toEqual(['<p>Start unsaved words again</p>', true])
  })

  test('a Restore of the text the room already holds takes out none of the typing past its save', async () => {
    const { world } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start unsaved words</p>')
    world.saving = async () => 'nothing'
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 2, html: '<p>Start unsaved words</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(2000)
    const typed = world.doc.store.clients.get(a.doc.clientID) ?? []

    expect([world.html(), typed.length > 0 && typed.some(item => !item.deleted)]).toEqual(['<p>Start unsaved words</p>', true])
  })

  test('one the site stores in another form than the API gave it is saved with its edit, for the saver to put into the room with that form in one change', async () => {
    const { world, pipeline } = ready({ stored: html => html.replace('Theirs', 'THEIRS') })
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    pipeline.outside(theirs(false, 2, '<p>Theirs</p>'))
    await world.advance(2000)
    const edit = world.saves.at(-1)?.input.edit
    const room = docOf(world.room.saved.y)

    expect([world.html(), edit && (Y.applyUpdate(room, edit), texts.toHtml(room))]).toEqual(['<p>THEIRS</p>', '<p>Theirs</p>'])
  })

  test('one whose save with its edit fails keeps a target that save itself moved to, and the room as it was', async () => {
    const { world, pipeline } = ready({ stored: html => html.replace('Theirs', 'THEIRS') })
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    world.saving = async (input) => {
      if (!input.edit) {
        return 'nothing'
      }
      world.room.target = { ...world.room.target, iri: DRAFT, draft: true }
      return 'failed'
    }
    pipeline.outside(theirs(false, 2, '<p>Theirs</p>'))
    await world.advance(1000)

    expect([world.html(), world.room.target.iri]).toEqual(['<p>Start</p>', DRAFT])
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

describe('an outside write leaving the text as the room holds it', () => {
  test('only moves the target and writes its row for the new version: no lock, no cut, no notice', async () => {
    const { world, pipeline } = ready()
    madeElsewhere(world, '<p>Start</p>')
    pipeline.outside(theirs(true, 1, '<p>Start</p>'))
    await world.advance(2000)

    expect([world.sent, world.room.target, world.writes.map(({ iri, forVersion, hash }) => [iri, forVersion, hash]), world.html(), pipeline.notice]).toMatchObject([
      [],
      { iri: DRAFT, draft: true, version: 1, html: '<p>Start</p>', row: { forVersion: 1 } },
      [[DRAFT, 1, texts.hash('<p>Start</p>')]],
      '<p>Start</p>',
      undefined,
    ])
  })

  test('in the API\'s own form, only moves the target and writes its row for the new version: no lock, no notice', async () => {
    const { world, pipeline } = ready()
    world.peers.get('a')!.type('<p>Start<br>more</p>')
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Start<br />more</p>' })
    pipeline.outside(theirs(false, 2, '<p>Start<br />more</p>'))
    await world.advance(2000)

    expect([world.of('lock').length, world.saves, world.room.target, world.writes.map(({ iri, forVersion, html }) => [iri, forVersion, html]), world.room.saved.html, world.html(), pipeline.notice]).toMatchObject([
      0,
      [],
      { iri: LIVE, draft: false, version: 2, html: '<p>Start<br />more</p>', row: { forVersion: 2 } },
      [[LIVE, 2, '<p>Start<br />more</p>']],
      '<p>Start<br />more</p>',
      '<p>Start<br>more</p>',
      undefined,
    ])
  })

  test('at a load whose row is stale only by version, moves the row on, quietly', async () => {
    const { world, pipeline } = ready()
    world.room.target = { ...world.room.target, version: 3, row: { iri: `${LIVE}/row`, version: 1, forVersion: 2, htmlHash: texts.hash('<p>Start</p>'), state: '', y: world.room.saved.y, gen: 0, lineage: 'lineage-1', term: 1, server: 'a', ops: 0 } }
    pipeline.outside(theirs(false, 3, '<p>Start</p>'))
    await world.advance(2000)

    expect([world.of('lock').length, world.writes.map(({ forVersion }) => forVersion), world.room.target.row?.forVersion]).toEqual([0, [3], 3])
  })

  test('leaves unsaved typing alone when the write kept the HTML of the room\'s last save', async () => {
    const { world, pipeline } = ready()
    world.peers.get('a')!.type('<p>Start unsaved</p>')
    pipeline.outside(theirs(false, 2, '<p>Start</p>'))
    await world.advance(2000)

    expect([world.of('lock').length, world.html(), world.room.target.version, texts.toHtml(docOf(world.writes[0]!.y))]).toEqual([0, '<p>Start unsaved</p>', 2, '<p>Start</p>'])
  })
})

describe('a read of the room\'s own save whose answer hasn\'t come back', () => {
  const ownRow = (world: OpsWorld, y: Uint8Array, html: string, version: number) => ({ iri: `${LIVE}/row`, version, forVersion: version, htmlHash: texts.hash(html), state: '', y, gen: 0, lineage: world.room.lineage, term: 1, server: 'a', ops: 0 })

  test('is no change from outside: no lock, the words typed since stay, and the next save goes over that version', async () => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start saved</p>')
    const saved = ownRow(world, Y.encodeStateAsUpdate(world.doc), '<p>Start saved</p>', 2)
    a.type('<p>Start saved since</p>')
    pipeline.outside({ ...theirs(false, 2, '<p>Start saved</p>'), row: saved })
    await world.advance(2000)

    expect([world.of('lock').length, world.html(), world.room.target.version, world.room.saved.html, world.room.saved.y]).toEqual([0, '<p>Start saved since</p>', 2, '<p>Start saved</p>', saved.y])
  })

  test('read for a version the room already moved past changes nothing', async () => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start saved</p>')
    const saved = ownRow(world, Y.encodeStateAsUpdate(world.doc), '<p>Start saved</p>', 1)
    world.room.target = { ...world.room.target, version: 3 }
    pipeline.outside({ ...theirs(false, 1, '<p>Start saved</p>'), row: saved })
    await world.advance(2000)

    expect([world.of('lock').length, world.room.target.version, world.room.saved.html]).toEqual([0, 3, '<p>Start</p>'])
  })

  test('holding what the room doesn\'t is a change from outside', async () => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    const elsewhere = docOf(Y.encodeStateAsUpdate(world.doc))
    elsewhere.transact(() => texts.replace(elsewhere, '<p>Start elsewhere</p>'))
    a.type('<p>Start since</p>')
    pipeline.outside({ ...theirs(false, 2, '<p>Start elsewhere</p>'), row: ownRow(world, Y.encodeStateAsUpdate(elsewhere), '<p>Start elsewhere</p>', 2) })
    await world.advance(2000)

    expect([world.of('lock').length, world.html()]).toEqual([1, '<p>Start elsewhere</p>'])
  })

  test('a draft discarded from outside becomes an outside op with its notice, never a moved target', async () => {
    const { world, pipeline, unlocked } = ready()
    const before = ownRow(world, world.room.saved.y, '<p>Start</p>', 1)
    world.api.set(LIVE, { ...world.api.get(LIVE)!, row: before })
    world.peers.get('a')!.type('<p>Start drafted</p>')
    world.room.target = { iri: DRAFT, draft: true, publishable: true, version: 1, html: '<p>Start drafted</p>', row: undefined }
    world.room.saved = { y: Y.encodeStateAsUpdate(world.doc), snapshot: Y.snapshot(world.doc), html: '<p>Start drafted</p>' }
    pipeline.outside({ ...theirs(false, 1, '<p>Start</p>'), row: before })
    await world.advance(2000)

    expect([world.of('lock').length, world.html(), unlocked()?.notice, world.room.target.iri]).toEqual([1, '<p>Start</p>', 'Changed outside the editor (by Ann)', LIVE])
  })

  test('a write given up as unknown that lands after an outside read moved only the target is still the room\'s past', async () => {
    const { world, pipeline } = ready()
    const rowWrites: number[] = []
    world.core.writeRow = async (target) => {
      rowWrites.push(target.version)
      return 'unknown' as const
    }
    const initial = world.room.saved
    world.peers.get('a')!.type('<p>Start more</p>')
    const given = Y.encodeStateAsUpdate(world.doc)
    pipeline.outside(theirs(false, 2, '<p>Start more</p>'))
    await world.advance(2000)
    const afterMove = world.room.saved
    world.peers.get('a')!.type('<p>Start more typed</p>')
    pipeline.outside({ ...theirs(false, 3, '<p>Start more</p>'), row: ownRow(world, given, '<p>Start more</p>', 3) })
    await world.advance(2000)

    expect([afterMove === initial, world.of('lock').length, world.html(), world.room.target.version, world.room.saved.y === given, Y.equalSnapshots(world.room.saved.snapshot, Y.snapshot(docOf(given))), rowWrites]).toEqual([true, 0, '<p>Start more typed</p>', 3, true, true, [2]])
  })

  test.each([
    ['on another lineage', { lineage: 'lineage-2' }],
    ['with the hash of other HTML', { htmlHash: texts.hash('<p>Start other</p>') }],
  ])('%s, even one the room holds all of, is a change from outside', async (_, other) => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start saved</p>')
    const saved = { ...ownRow(world, Y.encodeStateAsUpdate(world.doc), '<p>Start saved</p>', 2), ...other }
    a.type('<p>Start saved since</p>')
    pipeline.outside({ ...theirs(false, 2, '<p>Start saved</p>'), row: saved })
    await world.advance(2000)

    expect([world.of('lock').length, world.html(), world.room.saved.y === saved.y]).toEqual([1, '<p>Start saved</p>', false])
  })

  test('written for an earlier version than the one read is left to the rules for a change from outside', async () => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Start saved</p>')
    const saved = ownRow(world, Y.encodeStateAsUpdate(world.doc), '<p>Start saved</p>', 2)
    a.type('<p>Start saved since</p>')
    pipeline.outside({ ...theirs(false, 3, '<p>Start saved</p>'), row: saved })
    await world.advance(2000)

    expect([world.of('lock').length, world.html()]).toEqual([1, '<p>Start saved</p>'])
  })
})

describe('an outside write back to the room\'s last save, after an op whose row write was refused', () => {
  test('only moves the target: that op never put its text into the room, and nothing saves it', async () => {
    const { world, pipeline } = ready()
    world.core.writeRow = (write => async (target, y, html) => target.version === 2 ? 'refused' as const : write(target, y, html))(world.core.writeRow)
    pipeline.outside(theirs(false, 2, '<p>Start added</p>'))
    await world.advance(2000)
    pipeline.outside(theirs(false, 3, '<p>Start</p>'))
    await world.advance(2000)

    expect([world.of('lock').length, world.html(), world.room.target.version, world.saves.map(({ html }) => html)]).toEqual([1, '<p>Start</p>', 3, []])
  })
})

describe('an outside write of the text an op put in, after that op\'s row write\'s outcome was unknown', () => {
  test('only moves the target and writes the row it left behind for the new version: one lock, and nothing saves it', async () => {
    const { world, pipeline } = ready()
    world.core.writeRow = (write => async (target, y, html) => target.version === 2 ? 'unknown' as const : write(target, y, html))(world.core.writeRow)
    pipeline.outside(theirs(false, 2, '<p>Start added</p>'))
    await world.advance(2000)
    pipeline.outside(theirs(false, 3, '<p>Start added</p>'))
    await world.advance(2000)

    expect([world.of('lock').length, world.html(), world.room.target.version, world.room.target.row?.forVersion, world.saves.map(({ html }) => html)]).toEqual([1, '<p>Start added</p>', 3, 3, []])
  })
})

describe('an outside write that only moves the target', () => {
  test.each(['refused', 'unknown'] as const)('whose row write is %s moves the target with no row', async (written) => {
    const { world, pipeline } = ready()
    world.core.writeRow = async () => written
    pipeline.outside(theirs(false, 2, '<p>Start</p>'))
    await world.advance(2000)

    expect([world.of('lock').length, world.room.target.version, world.room.target.row]).toEqual([0, 2, undefined])
  })
})

describe('an op\'s edit goes into the room only once it is saved', () => {
  test('an owner standing down while the edit\'s row is written leaves the room without it', async () => {
    const { world, pipeline } = ready()
    let land: (row: 'unknown') => void = () => {}
    world.core.writeRow = () => new Promise(resolve => land = resolve)
    pipeline.outside(theirs(false, 2, '<p>Start added</p>'))
    await world.advance(2000)
    world.state.acting = false
    land('unknown')
    await world.advance(1000)

    expect([world.html(), world.of('unlock')]).toEqual(['<p>Start</p>', []])
  })

  test('an edit whose row write is refused leaves the room and its target as they were, and the text is read again so the change still comes in', async () => {
    const { world, pipeline, unlocked } = ready()
    const write = world.core.writeRow
    world.core.writeRow = async () => 'refused'
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Start added</p>' })
    pipeline.outside(theirs(false, 2, '<p>Start added</p>'))
    await world.advance(1000)
    const failed = [world.html(), world.room.target.version, unlocked()?.notice, world.logs.filter(({ event }) => event === 'abort').map(({ fields }) => fields?.reason)]
    world.core.writeRow = write
    await world.advance(5000)

    expect([failed, world.html(), world.room.target.version]).toEqual([['<p>Start</p>', 1, undefined, ['unsaved']], '<p>Start added</p>', 2])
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

  test('after its unlock, tells every server to close the text\'s windows as gone, so none stays editable', async () => {
    const { world, pipeline } = ready()
    pipeline.gone()
    await world.advance(2000)
    const sent = world.sent.map(({ type }) => type)

    expect([sent.slice(sent.indexOf('unlock')), world.of('gone')]).toEqual([['unlock', 'gone'], [{ type: 'gone' }]])
  })

  test('no other op closes the windows as gone', async () => {
    const { world } = onDraft()
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.done(opId, true, person)
    }
    world.start(deleteDraft())
    await world.advance(2000)

    expect([world.of('unlock').length, world.of('gone')]).toEqual([1, []])
  })
})

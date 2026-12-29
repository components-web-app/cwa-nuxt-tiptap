import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ReadFailed } from '../owner/reads'
import { createOpsWorld, deleteDraft, docOf, DRAFT, htmlOf, LIVE, publish, restore, ROOM, texts } from '../../../../test/utils/ops-core'
import type { OpsWorld } from '../../../../test/utils/ops-core'
import { createPipeline } from './pipeline'
import { ready } from '../../../../test/utils/ops-run'

const outsideAt = (version: number, html: string) => ({ gone: false as const, iri: LIVE, draft: false, version, html, row: undefined, item: {} })

describe('the action and the queue', () => {
  test.each([['publish', publish()], ['delete', deleteDraft()], ['restore', restore()]] as const)('a %s sends `go` to its starter, then waits at most 30 s for `done`', async (_kind, op) => {
    const { world } = ready({ draft: DRAFT })
    world.onGo = () => {}
    world.start(op)
    await world.advance(1000)
    const go = world.of('go')
    await world.advance(28_000)
    const waiting = world.of('unlock').length
    await world.advance(2000)

    expect([go, waiting, world.of('unlock').length]).toEqual([[{ type: 'go', opId: 'op-1' }], 0, 1])
  })

  test('a restore whose `done` never comes is aborted, unlocked with nothing changed and no notice, and its starter failed', async () => {
    const { world, unlocked } = ready()
    world.onGo = () => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Restored</p>' })
    }
    world.start(restore())
    await world.advance(31_000)

    expect([world.html(), unlocked()?.notice, world.of('fail'), world.logs.filter(({ event }) => event === 'abort').map(({ fields }) => fields?.reason)]).toEqual(['<p>Start</p>', undefined, [{ type: 'fail', opId: 'op-1', reason: 'undone' }], ['undone']])
  })

  test('`done` is taken only from the person who started the op', async () => {
    const { world } = ready()
    world.onGo = (opId) => {
      world.done(opId, true, 'someone else')
      world.clock.after(3000, () => world.done(opId, true, 'admin'))
    }
    world.start(restore())
    await world.advance(2000)
    const early = world.of('unlock').length
    await world.advance(2000)

    expect([early, world.of('unlock').length]).toEqual([0, 1])
  })

  test('an owner that stands down before `go` never sends it', async () => {
    const { world } = ready()
    world.saving = async () => {
      world.state.acting = false
      return 'saved'
    }
    world.start(restore())
    await world.advance(5000)

    expect([world.of('go'), world.of('unlock')]).toEqual([[], []])
  })

  test('an op whose owner stands down part way is logged as stood down, with nothing more sent', async () => {
    const { world } = ready()
    world.onGo = (opId, person) => {
      world.state.acting = false
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(5000)

    expect([world.logs.filter(({ event }) => event === 'abort').map(({ fields }) => fields?.reason), world.of('fail'), world.of('unlock')]).toEqual([['stood down'], [], []])
  })

  test('a read the API fails during an op aborts it, unlocked with nothing changed and its starter failed', async () => {
    const { world } = ready()
    world.core.fresh = async iri => Promise.reject(new ReadFailed(iri, 503))
    const before = Y.encodeStateVector(world.doc)
    world.start(restore())
    await world.advance(2000)

    expect([world.of('unlock').length, Y.encodeStateVector(world.doc), world.of('fail').map(({ reason }) => reason)]).toEqual([1, before, ['unreadable']])
  })

  test('ops run one at a time, first in, first out, and a start is run once', async () => {
    const { world } = ready()
    const order: string[] = []
    world.onGo = (opId, person) => {
      order.push(opId)
      world.clock.after(1000, () => world.done(opId, true, person))
    }
    world.start(restore(), { opId: 'one' })
    world.start(restore(), { opId: 'two' })
    world.start(restore(), { opId: 'one' })
    world.start(restore(), { opId: 'three' })
    await world.advance(10_000)

    expect([order, world.of('unlock').map(({ opId }) => opId)]).toEqual([['one', 'two', 'three'], ['one', 'two', 'three']])
  })

  test('an op waiting more than 12 s fails `busy` to its starter', async () => {
    const { world } = ready()
    world.onGo = () => {}
    world.start(restore(), { opId: 'long' })
    world.start(restore(), { opId: 'waiting' })
    await world.advance(12_100)

    expect(world.of('fail')).toEqual([{ type: 'fail', opId: 'waiting', reason: 'busy' }])
  })

  test('a done that fails an op still queued drops it, fails its starter, and locks no window for it', async () => {
    const { world } = ready()
    world.onGo = (opId, person) => {
      world.clock.after(3000, () => world.done(opId, true, person))
    }
    world.start(restore(), { opId: 'long' })
    world.start(restore(), { opId: 'waiting' })
    world.start(restore(), { opId: 'after' })
    world.done('waiting', false)
    world.done('waiting', false)
    await world.advance(40_000)

    expect([world.of('fail'), [...new Set(world.of('lock').map(({ opId }) => opId))]]).toEqual([[{ type: 'fail', opId: 'waiting', reason: 'done' }], ['long', 'after']])
  })

  test('a done for a queued op drops it only when it fails, and only from the person who started it', async () => {
    const { world } = ready()
    world.onGo = (opId, person) => {
      world.clock.after(3000, () => world.done(opId, true, person))
    }
    world.start(restore(), { opId: 'long' })
    world.start(restore(), { opId: 'waiting' })
    world.done('waiting', false, 'someone else')
    world.done('waiting', true)
    await world.advance(10_000)

    expect([world.of('fail'), world.of('unlock').map(({ opId }) => opId)]).toEqual([[], ['long', 'waiting']])
  })

  test('no op runs before the owner opens the pipeline, and a stop fails those waiting', async () => {
    const world = createOpsWorld()
    const pipeline = world.attach(createPipeline(world.core))
    world.start(restore())
    await world.advance(1000)
    const before = world.of('lock').length
    pipeline.stop('released')

    expect([before, world.of('fail').map(({ reason }) => reason)]).toEqual([0, ['released']])
  })

  test('two outside writes while one is queued become one op, with the newer text, however long it waits', async () => {
    const { world, pipeline } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(100)
    pipeline.outside(outsideAt(2, '<p>Two</p>'))
    pipeline.outside(outsideAt(3, '<p>Three</p>'))
    await world.advance(30_000)
    world.done('op-1', true)
    await world.advance(2000)

    expect([[...new Set(world.of('lock').map(({ opId }) => opId))].map(opId => opId.split(' ')[0]), world.html(), world.room.target.version]).toEqual([['op-1', 'outside'], '<p>Three</p>', 3])
  })

  test('an outside write while an outside op runs, before its edit, is taken into that op', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.ackAfter = 500
    pipeline.outside(outsideAt(2, '<p>Two</p>'))
    await world.advance(100)
    pipeline.outside(outsideAt(3, '<p>Three</p>'))
    await world.advance(5000)

    expect([world.of('lock').length, world.html(), world.writes.map(({ forVersion }) => forVersion)]).toEqual([1, '<p>Three</p>', [3]])
  })

  test('an outside write the room already holds, from an op of its own, runs nothing', async () => {
    const { world, pipeline } = ready()
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Earlier</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(1000)
    pipeline.outside(outsideAt(2, '<p>Earlier</p>'))
    await world.advance(2000)

    expect(world.of('lock').length).toBe(1)
  })

  test('an outside write read from the live version after the first save made the draft reads the draft, and runs nothing when it holds the last saved HTML', async () => {
    const { world, pipeline } = ready()
    world.peers.get('a')!.type('<p>Start mine</p>')
    world.api.set(DRAFT, { draft: true, version: 1, html: '<p>Start mine</p>' })
    world.core.retarget({ iri: DRAFT, draft: true, publishable: true, version: 1, html: '<p>Start mine</p>', row: undefined }, { y: Y.encodeStateAsUpdate(world.doc), snapshot: Y.snapshot(world.doc), html: '<p>Start mine</p>' })
    pipeline.outside(outsideAt(1, '<p>Start</p>'))
    await world.advance(5000)

    expect([world.html(), world.room.target.iri, world.of('lock').length]).toEqual(['<p>Start mine</p>', DRAFT, 0])
  })

  test('an outside write of the live version naming a draft the room never heard was made reads the draft, and runs nothing when the room holds the draft\'s text', async () => {
    const { world, pipeline } = ready()
    world.peers.get('a')!.type('<p>Start mine</p>')
    world.api.set(DRAFT, { draft: true, version: 1, html: '<p>Start mine</p>' })
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Start theirs</p>', draftResource: DRAFT })
    pipeline.outside({ ...outsideAt(2, '<p>Start theirs</p>'), item: { '@id': LIVE, 'draftResource': DRAFT } })
    await world.advance(5000)

    expect([world.html(), world.room.target.iri, world.of('lock').length]).toEqual(['<p>Start mine</p>', DRAFT, 0])
  })

  test('an outside write of the live version, read after the draft went, takes in the live version\'s text, and not the draft\'s going', async () => {
    const { world, pipeline } = ready({ draft: DRAFT })
    world.api.delete(DRAFT)
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Live</p>' })
    pipeline.outside(outsideAt(2, '<p>Live</p>'))
    await world.advance(5000)

    expect([world.html(), world.room.target.iri, world.of('gone').length]).toEqual(['<p>Live</p>', LIVE, 0])
  })

  test('an outside write of another version than the room\'s target, read again once the component went, runs the gone op', async () => {
    const { world, pipeline } = ready({ draft: DRAFT })
    world.api.delete(DRAFT)
    world.api.delete(LIVE)
    pipeline.outside(outsideAt(2, '<p>Live</p>'))
    await world.advance(5000)

    expect([world.html(), world.of('gone').length]).toEqual(['<p>Start</p>', 1])
  })

  test('an outside write of a draft made elsewhere, while the room\'s target is the live version, takes in the draft\'s text', async () => {
    const { world, pipeline } = ready()
    world.api.set(LIVE, { draft: false, version: 1, html: '<p>Start</p>', draftResource: DRAFT })
    world.api.set(DRAFT, { draft: true, version: 1, html: '<p>Theirs</p>' })
    pipeline.outside({ gone: false, iri: DRAFT, draft: true, version: 1, html: '<p>Theirs</p>', row: undefined, item: {} })
    await world.advance(5000)

    expect([world.html(), world.room.target.iri]).toEqual(['<p>Theirs</p>', DRAFT])
  })

  test('two refusals of one typist while one is queued fold into one op', async () => {
    const { world, pipeline } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(100)
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    pipeline.refuse('a1', [2], new Uint8Array(), new Uint8Array())
    world.done('op-1', true)
    await world.advance(2000)

    expect(world.of('lock').map(({ opId }) => opId.split(' ')[0])).toEqual(['op-1', 'refuse'])
  })

  test('a refusal heard while an op waits to lock runs before it', async () => {
    const { world, pipeline } = ready()
    world.onGo = () => {}
    world.start(restore())
    world.start(restore(), { opId: 'op-2' })
    await world.advance(100)
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    world.done('op-1', true)
    await world.advance(2000)
    world.done('op-2', true)
    await world.advance(2000)

    expect(world.of('lock').map(({ opId }) => opId.split(' ')[0])).toEqual(['op-1', 'refuse', 'op-2'])
  })

  test('a refusal heard after an op\'s save went out runs straight after it', async () => {
    const { world, pipeline } = ready({ draft: DRAFT })
    const save = world.saving
    world.saving = (input, holder) => new Promise(resolve => world.clock.after(1000, () => resolve(save(input, holder))))
    world.peers.get('a')!.type('<p>Start typed</p>')
    world.start(publish())
    world.start(restore(), { opId: 'op-2' })
    await world.advance(500)
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    await world.advance(8000)

    expect([world.saves[0]?.html, world.of('lock').map(({ opId }) => opId.split(' ')[0])]).toEqual(['<p>Start typed</p>', ['op-1', 'refuse', 'op-2']])
  })

  test('no save goes out between an op\'s unlock and a refusal waiting behind it', async () => {
    const { world, pipeline } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(100)
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    world.done('op-1', true)
    await world.advance(2000)

    expect([world.of('unlock').length, world.holds.indexOf(false), world.holds.length - 1]).toEqual([2, world.holds.length - 1, world.holds.length - 1])
  })

  test('saves are held from when a refusal waits behind an op until the refusal ends, though that op changes nothing', async () => {
    const { world, pipeline } = ready()
    pipeline.outside({ ...outsideAt(1, '<p>Start</p>'), item: { '@id': LIVE, 'draftResource': DRAFT } })
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    const atOnce = [...world.holds]
    await world.advance(2000)

    expect([atOnce, world.of('lock').length, world.holds.indexOf(false), world.holds.length - 1]).toEqual([[true], 1, world.holds.length - 1, world.holds.length - 1])
  })

  test('a component gone twice runs one op', async () => {
    const { world, pipeline } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(100)
    pipeline.gone()
    pipeline.gone()
    world.done('op-1', true)
    await world.advance(2000)

    expect(world.of('lock').map(({ opId }) => opId.split(' ')[0])).toEqual(['op-1', 'gone'])
  })
})

describe('the row an op writes (the row rule, L2)', () => {
  function keeping(world: OpsWorld, html: string) {
    const mine = docOf(world.room.saved.y)
    mine.transact(() => texts.replace(mine, html))
    world.start({ kind: 'keep', room: ROOM, update: Y.encodeStateAsUpdate(mine), seen: Y.encodeSnapshot(Y.snapshot(world.doc)) }, { server: 'a', conn: 'a1' })
  }

  function restoring(world: OpsWorld) {
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 2, html: '<p>Earlier</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
  }

  function watched(world: OpsWorld) {
    const rows: { forVersion: number, html: string | null, inRoom: boolean, unlocks: number }[] = []
    const write = world.core.writeRow
    world.core.writeRow = async (target, y, html) => {
      rows.push({ forVersion: target.version, html: htmlOf(docOf(y)), inRoom: Y.snapshotContainsUpdate(Y.snapshot(world.doc), y), unlocks: world.of('unlock').length })
      return write(target, y, html)
    }
    return rows
  }

  const ops = [
    ['restore', restoring, '<p>Earlier</p>', 2],
    ['publish', (world: OpsWorld) => {
      world.onGo = (opId, person) => {
        world.api.set(LIVE, { draft: false, version: 2, html: '<p>Published</p>' })
        world.api.delete(DRAFT)
        world.done(opId, true, person)
      }
      world.start(publish())
    }, '<p>Published</p>', 2],
    ['delete', (world: OpsWorld) => {
      world.onGo = (opId, person) => {
        world.api.delete(DRAFT)
        world.done(opId, true, person)
      }
      world.start(deleteDraft())
    }, '<p>Live</p>', 1],
  ] as const

  test.each(ops)('a %s whose HTML the API already stores writes the op\'s state as the row for the version stored before its edit goes into the room, and before the unlock', async (kind, run, html, version) => {
    const { world, unlocked } = ready(kind === 'restore' ? {} : { draft: DRAFT, html: '<p>Draft</p>' })
    kind === 'restore' || world.api.set(LIVE, { draft: false, version: 1, html: '<p>Live</p>', draftResource: DRAFT })
    const rows = watched(world)
    run(world)
    await world.advance(2000)

    expect([world.html(), rows.at(-1), world.room.target.row?.forVersion, unlocked()?.edit.length ? 'edit' : 'none']).toEqual([html, { forVersion: version, html, inRoom: false, unlocks: 0 }, version, 'edit'])
  })

  test('an outside write writes the op\'s state as the row for the version stored before its edit goes into the room', async () => {
    const { world, pipeline } = ready()
    const rows = watched(world)
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    pipeline.outside(outsideAt(2, '<p>Theirs</p>'))
    await world.advance(2000)

    expect([world.html(), rows]).toEqual(['<p>Theirs</p>', [{ forVersion: 2, html: '<p>Theirs</p>', inRoom: false, unlocks: 0 }]])
  })

  test('an op\'s edit whose row write\'s outcome is unknown still goes into the room and is unlocked with its notice, the row left behind for the next save', async () => {
    const { world, unlocked } = ready()
    world.core.writeRow = async () => 'unknown'
    restoring(world)
    await world.advance(2000)

    expect([world.html(), world.room.target.version, world.room.target.row, world.room.saved.html, unlocked()?.notice, world.of('fail')]).toEqual(['<p>Earlier</p>', 2, undefined, '<p>Earlier</p>', 'Restored by Ann', []])
  })

  test('an op\'s edit whose row write is refused never goes into the room: the op ends unsaved, and the text read again brings the stored HTML in by an outside op', async () => {
    const { world, unlocked } = ready()
    const write = world.core.writeRow
    let refusals = 1
    world.core.writeRow = async (target, y, html) => refusals-- > 0 ? 'refused' : write(target, y, html)
    restoring(world)
    await world.advance(1000)
    const refused = [world.html(), world.room.target.version, world.logs.filter(({ event }) => event === 'abort').map(({ fields }) => fields?.reason)]
    await world.advance(5000)

    expect([refused, world.html(), world.room.target.version, unlocked()?.opId.split(' ')[0], unlocked()?.notice]).toEqual([['<p>Start</p>', 1, ['unsaved']], '<p>Earlier</p>', 2, 'outside', 'Changed outside the editor (by Ann)'])
  })

  test('an op that ends unsaved after the draft it edits was deleted outside reads the live version again, and takes it in rather than ending the text as gone', async () => {
    const { world } = ready({ draft: DRAFT })
    const write = world.core.writeRow
    let refusals = 1
    world.core.writeRow = async (target, y, html) => refusals-- > 0 ? 'refused' : write(target, y, html)
    world.onGo = (opId, person) => {
      world.api.delete(DRAFT)
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Live</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(6000)

    expect([world.of('gone').length, world.room.target.iri, world.html()]).toEqual([0, LIVE, '<p>Live</p>'])
  })

  test('an op\'s edit whose save fails writes no row', async () => {
    const { world } = ready()
    const rows = watched(world)
    world.saving = async input => input.html === world.room.saved.html ? 'nothing' : 'failed'
    keeping(world, '<p>Mine</p>')
    await world.advance(2000)

    expect([world.html(), rows]).toEqual(['<p>Start</p>', []])
  })
})

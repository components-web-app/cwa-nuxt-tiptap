import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { SaveOutcome } from '../owner/core'
import { DRAFT, LIVE, publish, restore } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'

describe('the cut save', () => {
  test('is the room as it stands once covered, saved with the cookie of someone who typed', async () => {
    const { world } = ready()
    world.peers.get('a')!.type('<p>Start word</p>')
    world.state.typist = { server: 'b', conn: 'b7' }
    world.start(restore())
    await world.advance(1000)

    expect(world.saves.map(({ html, holder }) => [html, holder])).toEqual([['<p>Start word</p>', { server: 'b', conn: 'b7' }]])
  })

  test('takes the state, its snapshot and its HTML in one step', async () => {
    const { world } = ready()
    world.peers.get('a')!.type('<p>Start word</p>')
    world.start(restore())
    await world.advance(1000)
    const [{ input }] = world.saves as [typeof world.saves[0]]
    const doc = new Y.Doc({ gc: false })
    Y.applyUpdate(doc, input.y)

    expect([Y.equalSnapshots(Y.snapshot(doc), Y.decodeSnapshot(input.snapshot)), input.html]).toEqual([true, '<p>Start word</p>'])
  })

  test.each(['failed', 'unsaved', 'refused', 'gone', 'stopped'] as SaveOutcome[])('a cut save that comes back %s aborts the op, so a Publish never goes ahead without the latest words (61)', async (outcome) => {
    const { world, unlocked } = ready({ draft: DRAFT })
    world.peers.get('a')!.type('<p>Start latest</p>')
    world.saving = async () => outcome
    world.start(publish())
    await world.advance(5000)

    expect([world.of('go').length, world.writes.length, world.retargets.length, world.html(), unlocked()?.notice, world.of('fail').map(({ reason }) => reason)]).toEqual([0, 0, 0, '<p>Start latest</p>', undefined, [outcome]])
  })

  test('a cut save with no answer in 10 s aborts the op (61)', async () => {
    const { world, unlocked } = ready({ draft: DRAFT })
    world.saving = () => new Promise(() => {})
    world.start(publish())
    await world.advance(9900)
    const early = world.of('unlock').length
    await world.advance(200)

    expect([early, world.of('go').length, unlocked()?.opId, world.of('fail').map(({ reason }) => reason)]).toEqual([0, 0, 'op-1', ['failed']])
  })

  test('a cut save meeting an outside write is dropped, and the op takes that write in as its edit', async () => {
    const { world, pipeline, unlocked } = ready()
    world.peers.get('a')!.type('<p>Start unsaved</p>')
    world.saving = async () => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Outside</p>' })
      pipeline.outside({ gone: false, iri: LIVE, draft: false, version: 2, html: '<p>Outside</p>', row: undefined, item: {} })
      return 'outside'
    }
    world.start(restore(DRAFT))
    await world.advance(2000)

    expect([world.html(), world.room.target.version, world.of('go').length, world.of('lock').map(({ opId }) => opId), unlocked()?.notice]).toEqual(['<p>Outside</p>', 2, 1, ['op-1'], 'Changed outside the editor'])
  })

  test('a cut save meeting an outside write reads it itself', async () => {
    const { world } = ready()
    world.saving = async () => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Outside</p>' })
      return 'outside'
    }
    world.start(restore(DRAFT))
    await world.advance(2000)

    expect([world.html(), world.room.target.version]).toEqual(['<p>Outside</p>', 2])
  })

  test('a cut save meeting the draft deleted outside reads the live version, and the op goes on from it rather than ending the text as gone', async () => {
    const { world } = ready({ draft: DRAFT })
    world.peers.get('a')!.type('<p>Start unsaved</p>')
    world.saving = async () => {
      world.api.delete(DRAFT)
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Live</p>' })
      return 'outside'
    }
    world.start(restore())
    await world.advance(2000)

    expect([world.of('gone').length, world.room.target.iri, world.html()]).toEqual([0, LIVE, '<p>Live</p>'])
  })

  test.each([['an outside', 'outside'], ['a refuse', 'refuse'], ['a gone', 'gone']] as const)('%s op saves nothing first', async (_name, kind) => {
    const { world, pipeline } = ready()
    world.peers.get('a')!.type('<p>Start word</p>')
    kind === 'outside' && pipeline.outside({ gone: false, iri: LIVE, draft: false, version: 2, html: '<p>Theirs</p>', row: undefined, item: {} })
    kind === 'refuse' && pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    kind === 'gone' && pipeline.gone()
    await world.advance(2000)

    expect([world.of('unlock').length, world.saves.length]).toEqual([1, 0])
  })
})

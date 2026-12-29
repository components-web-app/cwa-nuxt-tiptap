import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { Row } from '../../text/state-row'
import { deleteDraft, docOf, DRAFT, LIVE, publish, texts, wordsIn } from '../../../../../test/utils/ops-core'
import { ready } from '../../../../../test/utils/ops-run'

function publishing(stored?: string) {
  const made = ready({ draft: DRAFT, html: '<p>Draft words</p>' })
  const { world } = made
  world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live</p>' })
  const atGo: number[] = []
  world.onGo = (opId, person) => {
    atGo.push(world.writes.length)
    world.api.set(LIVE, { ...world.api.get(LIVE)!, version: 5, html: stored ?? world.api.get(DRAFT)!.html })
    world.api.delete(DRAFT)
    world.done(opId, true, person)
  }
  return { ...made, atGo }
}

const oldRow = (y: Uint8Array, forVersion = 4, html = '<p>Live</p>'): Row => ({ iri: `${LIVE}/row`, version: 9, forVersion, htmlHash: texts.hash(html), state: '', y, gen: 0, lineage: 'lineage-1', term: 1, server: 'a', ops: 0 })

describe('publish', () => {
  test('writes the live version\'s row from the room before the publish, created at its current version, and again at its new version after (38)', async () => {
    const { world, atGo } = publishing()
    world.peers.get('a')!.type('<p>Draft words typed</p>')
    world.start(publish())
    await world.advance(2000)

    expect([atGo, world.writes.map(({ iri, forVersion, created, html }) => [iri, forVersion, created, html]), texts.toHtml(docOf(world.writes[0]!.y))]).toEqual([
      [1],
      [[LIVE, 4, true, '<p>Draft words typed</p>'], [LIVE, 5, false, '<p>Draft words typed</p>']],
      '<p>Draft words typed</p>',
    ])
  })

  test.each(['refused', 'unknown'] as const)('whose live version\'s row write is %s never asks the module to publish, and leaves the room and its target as they were', async (written) => {
    const { world, atGo } = publishing()
    world.core.writeRow = async () => written
    world.start(publish())
    await world.advance(2000)

    expect([atGo, world.of('go'), world.html(), world.room.target.iri, world.of('fail').length]).toEqual([[], [], '<p>Draft words</p>', DRAFT, 1])
  })

  test('settles the target on the live version, and leaves the room as it was when the publish kept the HTML, with "Published by X"', async () => {
    const { world, unlocked } = publishing()
    const before = Y.encodeStateVector(world.doc)
    world.start(publish())
    await world.advance(2000)

    expect([world.room.target, Y.encodeStateVector(world.doc), unlocked()?.notice]).toMatchObject([{ iri: LIVE, draft: false, version: 5, html: '<p>Draft words</p>' }, before, 'Published by Ann'])
  })

  test('puts the published HTML into the room as an edit when the publish changed it (43)', async () => {
    const { world, unlocked } = publishing('<p>Draft words cleaned</p>')
    world.start(publish())
    await world.advance(2000)

    expect([world.html(), world.writes.at(-1)?.hash, unlocked()?.notice]).toEqual(['<p>Draft words cleaned</p>', texts.hash('<p>Draft words cleaned</p>'), 'Published by Ann'])
  })

  test('a publish whose HTML the API only stored in its own form writes the live version\'s row and never its text, so no draft is made', async () => {
    const { world, unlocked } = publishing('<p>Draft words<br />here</p>')
    world.peers.get('a')!.type('<p>Draft words<br>here</p>')
    world.start(publish())
    await world.advance(2000)

    expect([world.saves.map(({ html }) => html), world.writes.map(({ iri, forVersion, html }) => [iri, forVersion, html]), world.room.target, unlocked()?.notice]).toMatchObject([
      ['<p>Draft words<br>here</p>'],
      [[LIVE, 4, '<p>Draft words<br>here</p>'], [LIVE, 5, '<p>Draft words<br />here</p>']],
      { iri: LIVE, draft: false, version: 5, html: '<p>Draft words<br />here</p>' },
      'Published by Ann',
    ])
  })

  test('a crash between the publish and its row write leaves one copy of the text, through an outside op in the same room (39)', async () => {
    const { world } = publishing()
    world.core.writeRow = (write => async (target, y, html) => target.version === 5 ? 'refused' as const : write(target, y, html))(world.core.writeRow)
    world.start(publish())
    await world.advance(2000)
    const next = docOf(world.writes[0]!.y)
    next.transact(() => texts.replace(next, world.api.get(LIVE)!.html))
    const window = docOf(Y.encodeStateAsUpdate(world.doc))
    Y.applyUpdate(window, Y.encodeStateAsUpdate(next))

    expect([world.writes.map(({ forVersion }) => forVersion), texts.toHtml(next), texts.toHtml(window)]).toEqual([[4], '<p>Draft words</p>', '<p>Draft words</p>'])
  })

  test('a failed publish writes the live version\'s row back as it was, so the draft\'s text never reaches it later (40)', async () => {
    const { world, unlocked } = publishing()
    const earlier = Y.encodeStateAsUpdate(docOf(world.room.saved.y))
    world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live</p>', row: oldRow(earlier) })
    world.onGo = (opId, person) => world.done(opId, false, person)
    const before = Y.encodeStateVector(world.doc)
    world.start(publish())
    await world.advance(2000)

    expect([world.writes.map(({ forVersion, hash }) => [forVersion, hash]), world.writes[1]!.y, Y.encodeStateVector(world.doc), world.room.target.iri, unlocked()?.notice]).toEqual([
      [[4, texts.hash('<p>Draft words</p>')], [4, texts.hash('<p>Live</p>')]],
      earlier,
      before,
      DRAFT,
      undefined,
    ])
  })

  test.each([
    ['an older version', 3, '<p>Live</p>'],
    ['another HTML', 4, '<p>Live before</p>'],
  ])('a failed publish whose live version\'s row was written for %s writes it back holding the live version\'s own text, never the row\'s', async (_name, forVersion, html) => {
    const { world } = publishing()
    const live = docOf(world.room.saved.y)
    live.transact(() => texts.replace(live, html))
    world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live more</p>', row: oldRow(Y.encodeStateAsUpdate(live), forVersion, html) })
    world.onGo = (opId, person) => world.done(opId, false, person)
    world.start(publish())
    await world.advance(2000)

    expect([world.writes[1]!.forVersion, world.writes[1]!.hash, wordsIn(world.writes[1]!.y)]).toEqual([4, texts.hash('<p>Live more</p>'), '<p>Live more</p>'])
  })

  test('a failed publish puts the live version\'s row back exactly as it was, its state, hash and label', async () => {
    const { world } = publishing()
    const before: Row = { ...oldRow(Y.encodeStateAsUpdate(docOf(world.room.saved.y))), state: 'signed before', gen: 2, lineage: 'lineage-0', term: 0, server: 'b', ops: 3 }
    world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live</p>', row: before })
    world.onGo = (opId, person) => world.done(opId, false, person)
    world.start(publish())
    await world.advance(2000)

    expect(world.api.get(LIVE)!.row).toEqual({ ...before, version: 2 })
  })

  test('a failed publish of a live version with no row it can put back writes the live HTML as a lineage of its own, never under the room\'s', async () => {
    const { world } = publishing()
    world.onGo = (opId, person) => world.done(opId, false, person)
    world.start(publish())
    await world.advance(2000)

    expect([world.writes[1]!.y, world.writes[1]!.hash, world.writes[1]!.created, world.writes[1]!.gen, world.writes[1]!.lineage]).toEqual([texts.seed('<p>Live</p>'), texts.hash('<p>Live</p>'), false, 1, 'lineage-apart'])
  })

  test('a failed publish whose live version\'s row was written for an older version of the same HTML writes the live HTML as a lineage of its own, never that row relabelled for the live version', async () => {
    const { world } = publishing()
    const live = docOf(world.room.saved.y)
    live.transact(() => texts.replace(live, '<p>Live</p>'))
    world.api.set(LIVE, { draft: false, version: 4, html: '<p>Live</p>', row: oldRow(Y.encodeStateAsUpdate(live), 3) })
    world.onGo = (opId, person) => world.done(opId, false, person)
    world.start(publish())
    await world.advance(2000)

    expect([world.writes[1]!.y, world.writes[1]!.lineage]).toEqual([texts.seed('<p>Live</p>'), 'lineage-apart'])
  })

  test.each([['publish', publish()], ['delete draft', deleteDraft()]] as const)('a %s of a text that can\'t be published fails without a lock', async (_name, op) => {
    const { world } = ready({ publishable: false })
    world.start(op)
    await world.advance(2000)

    expect([world.of('lock').length, world.of('fail').map(({ reason }) => reason)]).toEqual([0, ['not publishable']])
  })
})

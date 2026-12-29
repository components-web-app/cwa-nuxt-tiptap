import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { Holder } from '../saving/proxy'
import type { OwnerTexts, SaveOutcome, TextRoom } from './core'
import { createClaims } from './unsaved'
import { createPeople } from './people'
import { createSaveQueue } from './save-queue'
import { guardsOf } from './term'
import { typedBy } from '../../../../test/utils/credits'

function queueOver(answers: Record<string, SaveOutcome | Promise<SaveOutcome>>, local = ['a1', 'a2', 'a3'], acting = () => true) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, 'typed')
  const room = { name: 'room', doc, target: { version: 1 }, saved: { snapshot: Y.emptySnapshot } } as unknown as TextRoom
  const clock = { now: () => 0, after: () => () => {} }
  const people = createPeople({ server: 'a', clock, here: () => local.map(conn => ({ server: 'a', conn })) })
  const claims = createClaims({ server: 'a', clock, people })
  const asked: string[] = []
  const sent: string[] = []
  const stales: (() => boolean)[] = []
  const counted = { ops: 0 }
  const queue = createSaveQueue({
    clock,
    people,
    claims,
    saver: () => ({ save: async (input, holder: Holder, options) => {
      asked.push(holder.conn)
      stales.push(options?.stale ?? (() => false))
      sent.push(input.html ?? '')
      return answers[holder.conn] ?? 'saved'
    } }),
    room: () => room,
    ops: () => counted.ops,
    term: guardsOf(acting),
    dirty: () => true,
    texts: { toHtml: () => '<p>typed</p>' } as unknown as OwnerTexts,
    send: () => {},
  })
  return { queue, claims, asked, sent, counted, stales }
}

describe('the save queue', () => {
  test('a typist who cannot be saved as is passed over for someone else on the text at once, and no more than once', async () => {
    const { queue, claims, asked } = queueOver({ a2: 'unsaved', a1: 'unsaved' })
    claims.typed(typedBy('a', 'a2'))

    expect([await queue.save(undefined), asked]).toEqual(['unsaved', ['a2', 'a1']])
  })

  test('the next one on the text saves it when the typist cannot', async () => {
    const { queue, claims, asked } = queueOver({ a2: 'unsaved' })
    claims.typed(typedBy('a', 'a2'))

    expect([await queue.save(undefined), asked]).toEqual(['saved', ['a2', 'a1']])
  })

  test('with nobody who typed, a reader who cannot save it is passed over for the next', async () => {
    const { queue, asked } = queueOver({ a1: 'unsaved' })

    expect([await queue.save(undefined), asked]).toEqual(['saved', ['a1', 'a2']])
  })

  test('a save asked once the term ended stops before anyone is asked', async () => {
    const { queue, asked } = queueOver({}, undefined, () => false)

    expect([await queue.save(undefined), asked]).toEqual(['stopped', []])
  })

  test('a save as someone named, as one who left, is never tried as anyone else', async () => {
    const { queue, asked } = queueOver({ a3: 'unsaved' })

    expect([await queue.save(undefined, { server: 'a', conn: 'a3' }), asked]).toEqual(['unsaved', ['a3']])
  })

  test('while an op holds saves, one who leaves is kept and saved as once it ends', async () => {
    const { queue, asked } = queueOver({})
    queue.hold(true)
    const held = await queue.save(undefined, { server: 'a', conn: 'a3' })
    queue.hold(false)

    expect([held, await queue.save(undefined), asked]).toEqual(['unsaved', 'saved', ['a3']])
  })

  test('a save asked before an op holds saves that would start while it holds them sends nothing then, and is saved as the same person once the hold ends', async () => {
    const first = Promise.withResolvers<SaveOutcome>()
    const { queue, asked } = queueOver({ a1: first.promise })
    const out = queue.save(undefined, { server: 'a', conn: 'a1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const waiting = queue.save(undefined, { server: 'a', conn: 'a2' })
    queue.hold(true)
    first.resolve('saved')
    const during = await waiting
    const askedDuring = [...asked]
    queue.hold(false)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([await out, during, askedDuring, asked]).toEqual(['saved', 'unsaved', ['a1'], ['a1', 'a2']])
  })
  test('a given state still waiting when a later op locks is never sent as it was, and the room is saved instead once that op lets saves go', async () => {
    const first = Promise.withResolvers<SaveOutcome>()
    const { queue, sent, counted } = queueOver({ a1: first.promise })
    queue.save(undefined, { server: 'a', conn: 'a1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const given = queue.save({ y: new Uint8Array(), snapshot: new Uint8Array(), html: '<p>as it was</p>' }, { server: 'a', conn: 'a2' })
    counted.ops++
    queue.hold(true)
    first.resolve('saved')
    const during = await given
    const sentDuring = [...sent]
    queue.hold(false)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([during, sentDuring, sent]).toEqual(['unsaved', ['<p>typed</p>'], ['<p>typed</p>', '<p>typed</p>']])
  })

  test('a save built for one target that runs after an op retargeted the room writes nothing and is tried again later from the room', async () => {
    const first = Promise.withResolvers<SaveOutcome>()
    const { queue, sent, asked, counted } = queueOver({ a1: first.promise })
    queue.save(undefined, { server: 'a', conn: 'a1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const given = queue.save({ y: new Uint8Array(), snapshot: new Uint8Array(), html: '<p>as it was</p>' }, { server: 'a', conn: 'a2' })
    counted.ops++
    first.resolve('saved')

    expect([await given, sent, asked]).toEqual(['saved', ['<p>typed</p>', '<p>typed</p>'], ['a1', 'a2']])
  })
  test('a save already out when a later op locks is told it is stale, so it goes no further', async () => {
    const first = Promise.withResolvers<SaveOutcome>()
    const { queue, counted, stales } = queueOver({ a1: first.promise })
    const out = queue.save(undefined, { server: 'a', conn: 'a1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const before = stales[0]!()
    counted.ops++
    const after = stales[0]!()
    first.resolve('saved')
    await out

    expect([before, after]).toEqual([false, true])
  })
})

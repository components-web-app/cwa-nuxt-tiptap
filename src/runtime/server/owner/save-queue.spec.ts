import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { Holder } from '../saving/proxy'
import type { OwnerTexts, SaveInput, SaveOutcome, TextRoom } from './core'
import { createClaims } from './claims'
import { createPeople } from './people'
import { createSaveQueue } from './save-queue'

function queueOver(answers: Record<string, SaveOutcome | Promise<SaveOutcome>>, local = ['a1', 'a2', 'a3']) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, 'typed')
  const room = { name: 'room', doc, target: { version: 1 }, saved: { snapshot: Y.emptySnapshot } } as unknown as TextRoom
  const clock = { now: () => 0 }
  const people = createPeople({ server: 'a', clock, here: () => local.map(conn => ({ server: 'a', conn })) })
  const claims = createClaims({ server: 'a', clock, people })
  const asked: string[] = []
  const queue = createSaveQueue({
    clock,
    people,
    claims,
    saver: () => ({ save: async (_input, holder: Holder) => {
      asked.push(holder.conn)
      return answers[holder.conn] ?? 'saved'
    } }),
    room: () => room,
    acting: () => true,
    dirty: () => true,
    texts: { toHtml: () => '<p>typed</p>' } as unknown as OwnerTexts,
    send: () => {},
  })
  return { queue, claims, asked }
}

describe('the save queue', () => {
  test('a typist who cannot be saved as is passed over for someone else on the text at once, and no more than once', async () => {
    const { queue, claims, asked } = queueOver({ a2: 'unsaved', a1: 'unsaved' })
    claims.typed({ server: 'a', conn: 'a2' })

    expect([await queue.save(undefined), asked]).toEqual(['unsaved', ['a2', 'a1']])
  })

  test('the next one on the text saves it when the typist cannot', async () => {
    const { queue, claims, asked } = queueOver({ a2: 'unsaved' })
    claims.typed({ server: 'a', conn: 'a2' })

    expect([await queue.save(undefined), asked]).toEqual(['saved', ['a2', 'a1']])
  })

  test('with nobody who typed, a reader who cannot save it is passed over for the next', async () => {
    const { queue, asked } = queueOver({ a1: 'unsaved' })

    expect([await queue.save(undefined), asked]).toEqual(['saved', ['a1', 'a2']])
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

  test('a save of a state an op took, still waiting when that op ends, sends nothing while the next op holds saves, and the room is saved once that hold ends', async () => {
    const first = Promise.withResolvers<SaveOutcome>()
    const { queue, asked } = queueOver({ a1: first.promise })
    const taken = { y: new Uint8Array(), snapshot: new Uint8Array(), html: '<p>taken</p>' } as SaveInput
    queue.hold(true)
    const own = queue.save(taken, { server: 'a', conn: 'a1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    const late = queue.save(taken, { server: 'a', conn: 'a2' })
    queue.hold(false)
    queue.hold(true)
    first.resolve('saved')
    const during = await late
    const askedDuring = [...asked]
    queue.hold(false)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([await own, during, askedDuring, asked]).toEqual(['saved', 'unsaved', ['a1'], ['a1', 'a1']])
  })
})

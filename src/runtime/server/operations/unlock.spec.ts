import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { applyUnlock, LIVE, ROOM, restore, texts } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'

const restoredTo = (world: ReturnType<typeof ready>['world'], html: string) => {
  world.onGo = (opId, person) => {
    const known = world.api.get(LIVE)!
    world.api.set(LIVE, { ...known, version: known.version + 1, html })
    world.done(opId, true, person)
  }
}

describe('the edit and the unlock', () => {
  test('the unlock names the room, the op, the op count and the notice', async () => {
    const { world, unlocked } = ready()
    restoredTo(world, '<p>Earlier</p>')
    world.start(restore(), { person: 'ann', conn: 'a-ann-window' })
    await world.advance(1000)

    expect(unlocked()).toMatchObject({ type: 'unlock', opId: 'op-1', room: ROOM, ops: 1, notice: 'Restored by Ann' })
  })

  test('the edit is the owner\'s own change, never anyone\'s typing', async () => {
    const { world } = ready()
    const origins: unknown[] = []
    world.doc.on('afterTransaction', (transaction: Y.Transaction) => transaction.deleteSet.clients.size && origins.push(transaction.origin))
    restoredTo(world, '<p>Earlier</p>')
    world.start(restore())
    await world.advance(1000)

    expect(origins).toEqual([{ source: 'owner' }])
  })

  test('the unlock\'s edit brings a server holding only its acked state to the new text, and its sv is the room\'s right after the edit', async () => {
    const { world, unlocked } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.type('<p>Start typed</p>')
    restoredTo(world, '<p>Earlier</p>')
    world.start(restore())
    await world.advance(1000)
    const b = world.peers.get('b')!.doc

    expect([applyUnlock(b, unlocked()!), Y.encodeStateVector(b), unlocked()!.sv]).toEqual(['<p>Earlier</p>', Y.encodeStateVector(world.doc), Y.encodeStateVector(world.doc)])
  })

  test('the unlock carries the snapshot of the last save before the edit as base, and the snapshot just before the edit as prior (M2)', async () => {
    const { world, unlocked } = ready()
    world.peers.get('a')!.type('<p>Start saved</p>')
    let cut: Y.Snapshot | undefined
    const save = world.saving
    world.saving = async (input, holder) => {
      const outcome = await save(input, holder)
      cut = world.room.saved.snapshot
      return outcome
    }
    restoredTo(world, '<p>Earlier</p>')
    world.start(restore())
    await world.advance(1000)
    const prior = Y.decodeSnapshot(unlocked()!.prior)
    const before = Y.createDocFromSnapshot(world.doc, prior)

    expect([Y.equalSnapshots(Y.decodeSnapshot(unlocked()!.base), cut!), texts.toHtml(before)]).toEqual([true, '<p>Start saved</p>'])
  })

  test('nothing that lands after the edit is in the unlock: it never reads the room again', async () => {
    const { world, unlocked } = ready()
    restoredTo(world, '<p>Earlier</p>')
    const write = world.core.writeRow
    let atEdit: Uint8Array | undefined
    world.core.writeRow = async (target, y, html) => {
      atEdit = Y.encodeStateVectorFromUpdate(y)
      world.peers.get('a')!.type('<p>Earlier late</p>')
      return write(target, y, html)
    }
    world.start(restore())
    await world.advance(1000)

    expect(unlocked()!.sv).toEqual(atEdit)
    expect(Y.encodeStateVector(world.doc)).not.toEqual(atEdit)
  })

  test('the target is settled, and the edit saved, before the unlock', async () => {
    const { world } = ready()
    restoredTo(world, '<p>Earlier</p>')
    const order: string[] = []
    const send = world.core.send
    world.core.send = (message) => {
      message.type === 'unlock' && order.push(`unlock at version ${world.room.target.version}, ${world.writes.length} row written`)
      send(message)
    }
    world.start(restore())
    await world.advance(1000)

    expect(order).toEqual(['unlock at version 2, 1 row written'])
  })

  test('an op that changes nothing unlocks with nothing to apply that the room doesn\'t already hold', async () => {
    const { world, unlocked } = ready({ servers: ['a', 'b'] })
    world.start(restore('/_/components/other'))
    await world.advance(1000)
    const b = world.peers.get('b')!.doc

    expect([applyUnlock(b, unlocked()!), unlocked()!.sv, unlocked()!.notice, world.writes.length]).toEqual(['<p>Start</p>', Y.encodeStateVector(world.doc), undefined, 0])
  })

  test('the unlock says whether the op\'s edit changed the room', async () => {
    const { world, unlocked } = ready()
    world.start(restore('/_/components/other'))
    await world.advance(1000)
    const unchanged = unlocked()!.changed
    restoredTo(world, '<p>Earlier</p>')
    world.start(restore(), { opId: 'op-2' })
    await world.advance(1000)

    expect([unchanged, unlocked()!.changed]).toEqual([false, true])
  })

  test('the pipeline gives the last op\'s notice and which op left it for the owner\'s hello answers', async () => {
    const { world, pipeline } = ready()
    restoredTo(world, '<p>Earlier</p>')
    world.start(restore(), { opId: 'tab-op' })
    await world.advance(1000)

    expect([pipeline.notice, pipeline.running]).toEqual([{ text: 'Restored by Ann', opId: 'tab-op' }, false])
  })
})

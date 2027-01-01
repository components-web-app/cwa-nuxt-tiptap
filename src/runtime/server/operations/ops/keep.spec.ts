import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { applyUnlock, createOpsWorld, deleteDraft, docOf, DRAFT, LIVE, publish, restore, ROOM, texts } from '../../../../../test/utils/ops-core'
import type { OpsWorld } from '../../../../../test/utils/ops-core'
import { ready } from '../../../../../test/utils/ops-run'
import { seedRandom } from '../../../../../test/utils/seeded-random'
import { createPipeline } from '../pipeline'
import { DELETED_SINCE, MISSED_AN_OP, UNPLACED } from '../../../co-editing/protocol'
import { ownChanges } from '../../../co-editing/own-changes'
import { acceptedIfWhole } from '../../text/update-guard'
import { ISSUED_FROM, newClientId } from '../../access/grants'

function typeKeys(typist: { type: (html: string) => void }, before: string, keys: string, after: string) {
  ;[...keys].forEach((_, at) => typist.type(`<p>${before}${keys.slice(0, at + 1)}${after}</p>`))
}

const keepOf = (html: string, from: Uint8Array, seen = Y.encodeSnapshot(Y.snapshot(docOf(from)))) => {
  const copy = docOf(from)
  copy.transact(() => texts.replace(copy, html))
  return { kind: 'keep' as const, room: ROOM, update: Y.encodeStateAsUpdate(copy), seen }
}

function ownOf(world: OpsWorld, html: string, from = Y.encodeStateAsUpdate(world.doc), clientId = newClientId()) {
  const typed = docOf(from)
  typed.clientID = clientId
  typed.transact(() => texts.replace(typed, html))
  return { typed, own: Y.encodeStateAsUpdate(typed, Y.encodeStateVector(docOf(from))) }
}

const drawn = vi.hoisted(() => ({ value: undefined as bigint | undefined }))

vi.mock('../../text/fork', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../text/fork')>()
  const bytes = (value: bigint) => {
    let next = value
    return () => {
      const made = new Uint8Array(8)
      new DataView(made.buffer).setBigUint64(0, next)
      next = next === 0n ? 2n ** 64n - 1n : next - 1n
      return made
    }
  }
  return { ...actual, belowIssued: (doc: Y.Doc) => actual.belowIssued(doc, drawn.value === undefined ? undefined : bytes(drawn.value)) }
})

const seenIn = (world: OpsWorld) => Y.encodeSnapshot(Y.snapshot(world.doc))

function onlyIn(after: Y.Snapshot, before: Y.Snapshot) {
  const ds = Y.createDeleteSet()
  after.ds.clients.forEach((ranges, client) => {
    const clocks = ranges.flatMap(({ clock, len }) => Array.from({ length: len }, (_, at) => clock + at)).filter(clock => !Y.isDeleted(before.ds, Y.createID(client, clock)))
    clocks.length && ds.clients.set(client, clocks.map(clock => ({ clock, len: 1 })) as typeof ranges)
  })
  return ds
}

function restoredFirst() {
  const made = ready({ servers: ['a', 'b'] })
  const { world } = made
  world.onGo = (opId, person) => {
    world.api.set(LIVE, { ...world.api.get(LIVE)!, version: world.api.get(LIVE)!.version + 1, html: '<p>Earlier</p>' })
    world.done(opId, true, person)
  }
  return made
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

  test('its edit is credited to the person who chose it', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper', user: '/_api/users/keeper' })
    await world.advance(2000)

    expect(world.credits.filter(({ change }) => change.clients.length).map(({ user }) => user)).toEqual(['/_api/users/keeper'])
  })

  test.each(['outside', 'failed', 'unsaved'] as const)('a keep whose own save ends %s fails before its unlock and leaves the room as it was, so its window shows its words again', async (outcome) => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.saving = async input => input.html === world.room.saved.html ? 'nothing' : outcome
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.sent.flatMap(message => message.type === 'fail' || message.type === 'unlock' ? [[message.type, message.opId]] : [])]).toEqual(['<p>Start</p>', [['fail', 'op-1'], ['unlock', 'op-1']]])
  })

  test.each([['already holds the keeper\'s text', '<p>Mine</p>'], ['holds other text', undefined]] as const)('a keep whose first save meets a change from outside, while the room %s, fails before its unlock and that change goes in, since the keeper decided before seeing it', async (_, typed) => {
    const { world } = ready({ servers: ['a', 'b'] })
    typed && world.peers.get('a')!.type(typed)
    let saves = 0
    world.saving = async () => {
      if (saves++ > 0) {
        return 'saved'
      }
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Outside</p>' })
      return 'outside'
    }
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.sent.flatMap(message => message.type === 'fail' || message.type === 'unlock' ? [[message.type, message.opId]] : [])]).toEqual(['<p>Outside</p>', [['fail', 'op-1'], ['unlock', 'op-1']]])
  })

  test.each(['saved', 'nothing'] as const)('a keep whose own save ends %s only unlocks', async (outcome) => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.saving = async input => input.html === world.room.saved.html ? 'nothing' : outcome
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect(world.sent.flatMap(message => message.type === 'fail' || message.type === 'unlock' ? [message.type] : [])).toEqual(['unlock'])
  })

  test('a keep decided before another op\'s edit reached its window fails with no lock, and leaves that op\'s text', async () => {
    const { world } = restoredFirst()
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    world.start(keepOf('<p>Mine</p>', world.room.saved.y), { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(4000)

    expect([world.html(), world.of('lock').map(({ opId }) => opId), world.of('fail').map(({ opId, reason }) => [opId, reason])]).toEqual(['<p>Earlier</p>', ['restore-1'], [['keep-1', MISSED_AN_OP]]])
  })

  test('a keep decided before an op\'s edit reached its window fails, though an op that changed nothing ran after that edit', async () => {
    const { world, pipeline } = restoredFirst()
    const seen = world.room.saved.y
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    await world.advance(2000)
    pipeline.refuse('b-gone', [], new Uint8Array(), new Uint8Array())
    await world.advance(2000)
    world.start(keepOf('<p>Mine</p>', seen), { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail').map(({ opId, reason }) => [opId, reason])]).toEqual(['<p>Earlier</p>', [['keep-1', MISSED_AN_OP]]])
  })

  test('a keep whose window holds the last op\'s edit replaces what others typed since', async () => {
    const { world } = restoredFirst()
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    await world.advance(2000)
    const seen = Y.encodeSnapshot(Y.snapshot(world.doc))
    world.peers.get('a')!.type('<p>Earlier, typed</p>')
    world.start(keepOf('<p>Mine</p>', world.room.saved.y, seen), { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>Mine</p>', []])
  })

  test('a keep whose window holds the last op\'s new words but not what it removed missed it too', async () => {
    const { world } = restoredFirst()
    const before = Y.snapshot(world.doc)
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    await world.advance(2000)
    const seen = Y.encodeSnapshot(Y.createSnapshot(before.ds, Y.snapshot(world.doc).sv))
    world.start(keepOf('<p>Mine</p>', world.room.saved.y, seen), { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail').map(({ opId }) => opId)]).toEqual(['<p>Earlier</p>', ['keep-1']])
  })

  test('a keep whose window lacks only others\' changes from before the last op still replaces them', async () => {
    const { world } = restoredFirst()
    const typist = world.peers.get('a')!
    typist.type('<p>Stax</p>')
    const before = Y.snapshot(world.doc)
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    await world.advance(2000)
    const after = Y.snapshot(world.doc)
    const seen = Y.encodeSnapshot(Y.createSnapshot(onlyIn(after, before), new Map([...after.sv].filter(([client]) => client !== typist.doc.clientID))))
    world.start(keepOf('<p>Mine</p>', world.room.saved.y, seen), { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>Mine</p>', []])
  })

  test('a keep whose window lacks the last character of the last op\'s edit missed it', async () => {
    const { world } = restoredFirst()
    const before = Y.snapshot(world.doc)
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    await world.advance(2000)
    const after = Y.snapshot(world.doc)
    const seen = Y.encodeSnapshot(Y.createSnapshot(after.ds, new Map([...after.sv].map(([client, clock]) => [client, clock > (before.sv.get(client) ?? 0) ? clock - 1 : clock]))))
    world.start(keepOf('<p>Mine</p>', world.room.saved.y, seen), { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail').map(({ opId }) => opId)]).toEqual(['<p>Earlier</p>', ['keep-1']])
  })

  test('a keep whose window\'s view cannot be read fails once any op has run', async () => {
    const { world } = restoredFirst()
    world.start(restore(), { opId: 'restore-1', person: 'Ann' })
    await world.advance(2000)
    world.start({ ...keepOf('<p>Mine</p>', world.room.saved.y), seen: new Uint8Array([255, 255]) }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail').map(({ opId }) => opId)]).toEqual(['<p>Earlier</p>', ['keep-1']])
  })

  test('a keep naming the text its keys were typed onto puts only those keys onto the text as it is now, so words typed and saved since stay, each once', async () => {
    const { world, unlocked } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const onto = Y.encodeSnapshot(Y.snapshot(world.doc))
    const words = keepOf('<p>Buying mine a house</p>', world.room.saved.y)
    world.peers.get('a')!.type('<p>Buying a house theirs</p>')
    world.start({ ...words, seen: Y.encodeSnapshot(Y.snapshot(world.doc)), onto }, { server: 'b', conn: 'b-keeper', user: '/_api/users/keeper' })
    await world.advance(2000)

    expect([world.html(), world.saves.map(({ html }) => html), applyUnlock(world.peers.get('a')!.doc, unlocked()!), world.of('fail'), unlocked()?.notice]).toEqual([
      '<p>Buying mine a house theirs</p>',
      ['<p>Buying a house theirs</p>', '<p>Buying mine a house theirs</p>'],
      '<p>Buying mine a house theirs</p>',
      [],
      'Ann kept their version',
    ])
  })

  test.each([['removed', '<p>Second</p>'], ['made a heading', '<h2>Buying a house</h2><p>Second</p>']])('a keep naming the text its keys were typed onto, whose paragraph someone else %s since, puts the window\'s whole text back, never losing the keys', async (_change, theirs) => {
    const { world } = ready({ html: '<p>Buying a house</p><p>Second</p>', servers: ['a', 'b'] })
    const onto = Y.encodeSnapshot(Y.snapshot(world.doc))
    const words = keepOf('<p>Buying a house mine</p><p>Second</p>', world.room.saved.y)
    world.peers.get('a')!.type(theirs)
    world.start({ ...words, seen: Y.encodeSnapshot(Y.snapshot(world.doc)), onto }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>Buying a house mine</p><p>Second</p>', []])
  })

  test('a keep naming the text its keys were typed onto, sent again once its first went in, changes nothing more', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const onto = Y.encodeSnapshot(Y.snapshot(world.doc))
    const words = keepOf('<p>Buying mine a house</p>', world.room.saved.y)
    world.peers.get('a')!.type('<p>Buying a house theirs</p>')
    const op = { ...words, seen: Y.encodeSnapshot(Y.snapshot(world.doc)), onto }
    world.start(op, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)
    const saves = world.saves.length
    world.start({ ...op, seen: Y.encodeSnapshot(Y.snapshot(world.doc)) }, { opId: 'keep-2', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.saves.slice(saves).filter(({ input }) => input.edit), world.of('fail'), world.of('unlock').at(-1)?.notice]).toEqual(['<p>Buying mine a house theirs</p>', [], [], undefined])
  })

  test.each([1, 2, 3, 4, 5, 6, 7, 8])('a keep naming the text its keys were typed onto puts them before a word someone typed at their place since that starts with the letter after it, never inside it (seed %i)', async (seed) => {
    seedRandom(seed)
    const { world } = ready({ html: '<p>to be eaten</p>', servers: ['a', 'b'] })
    const onto = Y.encodeSnapshot(Y.snapshot(world.doc))
    const words = keepOf(`<p>to b${seed} mine de eaten</p>`, world.room.saved.y)
    const typist = world.peers.get('a')!
    typist.doc.clientID = newClientId()
    typeKeys(typist, 'to b', ' deuekx0', 'e eaten')
    world.start({ ...words, seen: Y.encodeSnapshot(Y.snapshot(world.doc)), onto }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual([`<p>to b${seed} mine d deuekx0e eaten</p>`, []])
  })

  test('a keep naming the text its keys were typed onto, sent again after someone with a lower editor ID than any typed, changes nothing more', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const onto = Y.encodeSnapshot(Y.snapshot(world.doc))
    const op = { ...keepOf('<p>Buying mine a house</p>', world.room.saved.y), onto }
    world.start({ ...op, seen: Y.encodeSnapshot(Y.snapshot(world.doc)) }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)
    const typist = world.peers.get('a')!
    Y.applyUpdate(typist.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    typist.doc.clientID = 2 ** 32
    typist.type('<p>Buying mine a house low</p>')
    await world.advance(2000)
    const saves = world.saves.length
    world.start({ ...op, seen: Y.encodeSnapshot(Y.snapshot(world.doc)) }, { opId: 'keep-2', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.saves.slice(saves).filter(({ input }) => input.edit), world.of('fail')]).toEqual(['<p>Buying mine a house low</p>', [], []])
  })

  test('a keep naming text with deletes the room never had puts the window\'s whole text back', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const elsewhere = docOf(world.room.saved.y)
    ;((elsewhere.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 7)
    world.peers.get('a')!.type('<p>Buying a house theirs</p>')
    world.start({ ...keepOf('<p>mine a house</p>', world.room.saved.y), seen: Y.encodeSnapshot(Y.snapshot(world.doc)), onto: Y.encodeSnapshot(Y.snapshot(elsewhere)) }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>mine a house</p>', []])
  })

  test('a keep naming text the room doesn\'t hold puts the window\'s whole text back, as any other keep', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const elsewhere = docOf(world.room.saved.y)
    elsewhere.transact(() => texts.replace(elsewhere, '<p>Never sent</p>'))
    world.peers.get('a')!.type('<p>Buying a house theirs</p>')
    world.start({ ...keepOf('<p>Buying mine a house</p>', world.room.saved.y), seen: Y.encodeSnapshot(Y.snapshot(world.doc)), onto: Y.encodeSnapshot(Y.snapshot(elsewhere)) }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>Buying mine a house</p>', []])
  })

  test('a keep with its window\'s own update puts only that update onto the text as it is now, so words others typed since stay, credited to the keeper', async () => {
    const { world, unlocked } = ready({ html: '<p>Buying a house</p><p>Second</p>', servers: ['a', 'b'] })
    const { own } = ownOf(world, '<p>Buying mine a house</p><p>Second</p>')
    world.peers.get('a')!.type('<p>Buying a house</p><p>Second theirs</p>')
    world.start({ ...keepOf('<p>Buying mine a house</p><p>Second</p>', world.room.saved.y), seen: seenIn(world), own }, { server: 'b', conn: 'b-keeper', user: '/_api/users/keeper' })
    await world.advance(2000)

    expect([world.html(), applyUnlock(world.peers.get('a')!.doc, unlocked()!), world.of('fail'), unlocked()?.notice, world.credits.filter(({ change }) => change.clients.length).map(({ user }) => user).at(-1)]).toEqual([
      '<p>Buying mine a house</p><p>Second theirs</p>',
      '<p>Buying mine a house</p><p>Second theirs</p>',
      [],
      'Ann kept their version',
      '/_api/users/keeper',
    ])
  })

  test('a keep with its window\'s own update, sent again once its first went in, changes nothing more', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const { own } = ownOf(world, '<p>Buying mine a house</p>')
    const op = { ...keepOf('<p>Buying mine a house</p>', world.room.saved.y), own }
    world.start({ ...op, seen: seenIn(world) }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)
    const saves = world.saves.length
    world.start({ ...op, seen: seenIn(world) }, { opId: 'keep-2', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.saves.slice(saves).filter(({ input }) => input.edit), world.of('fail'), world.of('unlock').at(-1)?.notice]).toEqual(['<p>Buying mine a house</p>', [], [], undefined])
  })

  test('a keep with its window\'s own update, sent again after someone erased the words it put in, changes nothing and fails nothing', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const { own } = ownOf(world, '<p>Buying mine a house</p>')
    const op = { ...keepOf('<p>Buying mine a house</p>', world.room.saved.y), own }
    world.start({ ...op, seen: seenIn(world) }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)
    const typist = world.peers.get('a')!
    Y.applyUpdate(typist.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    typist.type('<p>Buying a house</p>')
    await world.advance(2000)
    world.start({ ...op, seen: seenIn(world) }, { opId: 'keep-2', server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>Buying a house</p>', []])
  })

  test.each([['removed', '<p>Second</p>'], ['made a heading', '<h2>Buying a house</h2><p>Second</p>']])('a keep with its window\'s own update, whose paragraph someone else %s since, fails as unplaced and changes nothing, so its words go to Copy', async (_change, theirs) => {
    const { world, unlocked } = ready({ html: '<p>Buying a house</p><p>Second</p>', servers: ['a', 'b'] })
    const { own } = ownOf(world, '<p>Buying mine a house</p><p>Second</p>')
    world.peers.get('a')!.type(theirs)
    const before = world.html()
    world.start({ ...keepOf('<p>Buying mine a house</p><p>Second</p>', world.room.saved.y), seen: seenIn(world), own }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([before, world.html(), world.of('fail').map(({ reason }) => reason), unlocked()?.changed]).toEqual([theirs, theirs, [UNPLACED], false])
  })

  test('a keep with its window\'s own update that doesn\'t apply whole to the room fails as unplaced and changes nothing', async () => {
    const { world } = ready({ html: '<p>Buying a house</p>', servers: ['a', 'b'] })
    const { typed } = ownOf(world, '<p>Buying never sent a house</p>')
    const { own } = ownOf(world, '<p>Buying never sent a house mine</p>', Y.encodeStateAsUpdate(typed), typed.clientID)
    world.start({ ...keepOf('<p>Buying never sent a house mine</p>', world.room.saved.y), seen: seenIn(world), own }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail').map(({ reason }) => reason)]).toEqual(['<p>Buying a house</p>', [UNPLACED]])
  })

  test('a keep with its window\'s own update and keys typed onto the text with that update in puts both in, so words others typed since stay', async () => {
    const { world } = ready({ html: '<p>Buying a house</p><p>Second</p>', servers: ['a', 'b'] })
    const { typed, own } = ownOf(world, '<p>Buying mine a house</p><p>Second</p>')
    const onto = Y.encodeSnapshot(Y.snapshot(typed))
    world.peers.get('a')!.type('<p>Buying a house</p><p>Second theirs</p>')
    world.start({ ...keepOf('<p>Buying mine a house keys</p><p>Second</p>', world.room.saved.y), seen: seenIn(world), own, onto }, { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([world.html(), world.of('fail')]).toEqual(['<p>Buying mine a house keys</p><p>Second theirs</p>', []])
  })

  describe('after a Delete', () => {
    function deleted(html = '<p>Draft words</p>', live = '<p>Live</p>') {
      const made = ready({ draft: DRAFT, html, servers: ['a', 'b'] })
      made.world.api.set(LIVE, { draft: false, version: 4, html: live })
      made.world.onGo = (opId, person) => {
        made.world.api.delete(DRAFT)
        made.world.done(opId, true, person)
      }
      return made
    }

    test('a keep of the whole text decided before a Delete that ran since fails with no lock, so the deleted draft never comes back', async () => {
      const { world } = deleted()
      const before = world.core.ops()
      world.start(deleteDraft(), { opId: 'delete-1' })
      await world.advance(2000)
      world.start({ ...keepOf('<p>Draft words mine</p>', world.room.saved.y), seen: seenIn(world), at: before }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
      await world.advance(2000)

      expect([world.html(), world.of('lock').map(({ opId }) => opId), world.of('fail').map(({ opId, reason }) => [opId, reason])]).toEqual(['<p>Live</p>', ['delete-1'], [['keep-1', DELETED_SINCE]]])
    })

    test('own typing just after draft words the Delete rewrote goes in after the live words put there, never inside them', async () => {
      const { world } = deleted('<p>Hello brave world</p>', '<p>Hello bold world</p>')
      const typed = docOf(Y.encodeStateAsUpdate(world.doc))
      typed.clientID = ISSUED_FROM
      ;((typed.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(11, ' new')
      const own = Y.encodeStateAsUpdate(typed, Y.encodeStateVector(world.doc))
      world.start(deleteDraft(), { opId: 'delete-1' })
      await world.advance(2000)
      world.start({ ...keepOf('<p>Hello bold new world</p>', world.room.saved.y), seen: seenIn(world), own }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
      await world.advance(2000)

      expect([world.html(), world.of('fail')]).toEqual(['<p>Hello bold new world</p>', []])
    })

    test.each([0n, 2n ** 51n - 2n ** 32n - 1n, 2n ** 52n - 2n ** 32n - 1n, 2n ** 64n - 1n])('keys held through the Delete at the place its edit put live words go in after those words, whatever ID its edit drew (draw %s)', async (draw) => {
      drawn.value = draw
      const { world } = deleted('<p>Hello world</p>', '<p>Hello big world</p>')
      const onto = Y.encodeSnapshot(Y.snapshot(world.doc))
      world.start(deleteDraft(), { opId: 'delete-1' })
      await world.advance(2000)
      world.start({ ...keepOf('<p>Hello new world</p>', world.room.saved.y), seen: seenIn(world), onto }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
      await world.advance(2000)
      drawn.value = undefined

      expect([world.html(), world.of('fail')]).toEqual(['<p>Hello big new world</p>', []])
    })

    test('a keep of the whole text that names no op count is taken as decided before every Delete, so it fails with no lock', async () => {
      const { world } = deleted()
      world.start(deleteDraft(), { opId: 'delete-1' })
      await world.advance(2000)
      world.start({ ...keepOf('<p>Draft words mine</p>', world.room.saved.y), seen: seenIn(world) }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
      await world.advance(2000)

      expect([world.html(), world.of('fail').map(({ opId, reason }) => [opId, reason])]).toEqual(['<p>Live</p>', [['keep-1', DELETED_SINCE]]])
    })

    test.each([
      ['the whole text decided after that Delete', (world: OpsWorld) => ({ ...keepOf('<p>Live mine</p>', world.room.saved.y), at: world.core.ops() })],
      ['its window\'s own update', (world: OpsWorld) => ({ ...keepOf('<p>Live mine</p>', world.room.saved.y), own: ownOf(world, '<p>Live mine</p>').own, at: 0 })],
    ])('a keep of %s goes in', async (_kind, keep) => {
      const { world } = deleted()
      world.start(deleteDraft(), { opId: 'delete-1' })
      await world.advance(2000)
      world.start({ ...keep(world), seen: seenIn(world) }, { opId: 'keep-1', server: 'b', conn: 'b-keeper' })
      await world.advance(2000)

      expect([world.html(), world.of('fail')]).toEqual(['<p>Live mine</p>', []])
    })
  })

  test('use theirs changes nothing: a window keeping the text the room already holds edits nothing and notices nobody (26)', async () => {
    const { world, unlocked } = ready()
    const before = Y.encodeStateVector(world.doc)
    world.start(keepOf('<p>Start</p>', world.room.saved.y), { server: 'b', conn: 'b-keeper' })
    await world.advance(2000)

    expect([Y.encodeStateVector(world.doc), world.saves.length, world.writes.length, unlocked()?.notice, world.of('fail')]).toEqual([before, 1, 0, undefined, []])
  })
})

describe('a keep queued behind a slow op', () => {
  function behind(ms: number) {
    const made = ready({ servers: ['a', 'b'] })
    made.world.onGo = (opId, person) => {
      opId === 'slow' && made.world.clock.after(ms, () => made.world.done(opId, true, person))
    }
    made.world.start(restore(), { opId: 'slow' })
    made.world.start(keepOf('<p>Mine</p>', made.world.room.saved.y), { opId: 'keep', server: 'b', conn: 'b-keeper' })
    return made
  }

  test('not started within 8 s of being heard fails `late` to its starter, locks no window and makes no edit, so a window that gave up on it never has its typing replaced', async () => {
    const { world } = behind(9000)
    await world.advance(20_000)

    expect([world.of('fail'), [...new Set(world.of('lock').map(({ opId }) => opId))], world.html()]).toEqual([[{ type: 'fail', opId: 'keep', reason: 'late' }], ['slow'], '<p>Start</p>'])
  })

  test('started within 8 s still runs', async () => {
    const { world } = behind(5000)
    await world.advance(20_000)

    expect([world.of('fail'), world.html()]).toEqual([[], '<p>Mine</p>'])
  })

  test('a Keep mine whose window gave up before its lock makes no edit, and its unlock changes nothing', async () => {
    const { world, unlocked } = behind(5000)
    world.peers.get('a')!.ackAfter = 2000
    world.clock.after(8000, () => world.done('keep', false))
    await world.advance(20_000)

    expect([world.of('fail'), [...new Set(world.of('lock').map(({ opId }) => opId))], world.html(), unlocked()?.opId, applyUnlock(world.peers.get('a')!.doc, unlocked()!)]).toEqual([[{ type: 'fail', opId: 'keep', reason: 'done' }], ['slow', 'keep'], '<p>Start</p>', 'keep', '<p>Start</p>'])
  })

  test('a Keep mine whose window left while it ran, rather than giving up, still puts its words in', async () => {
    const { world } = behind(5000)
    world.peers.get('a')!.ackAfter = 2000
    world.clock.after(8000, () => world.done('keep', false, 'admin', true))
    await world.advance(20_000)

    expect([world.of('fail'), world.html()]).toEqual([[], '<p>Mine</p>'])
  })
})

describe('refuse', () => {
  function refusing(options: Parameters<typeof ready>[0] = {}) {
    const made = ready({ servers: ['a', 'b'], ...options })
    const { world } = made
    const [refused, other] = [world.peers.get('a')!, world.peers.get('b')!]
    refused.type('<p>Start</p><p>Refused words</p>')
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    const own = ownChanges(other.doc, origin => origin === 'sync')
    other.type('<p>Start</p><p>Refused other words</p>')
    const copy = docOf(Y.encodeStateAsUpdate(world.doc))
    const seen = Y.encodeSnapshot(Y.snapshot(copy))
    copy.transact(() => copy.getXmlFragment('default').delete(1, 1))
    const undo = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc))
    return { ...made, refused, other, own, undo, seen }
  }

  test('removes that typist\'s unsaved changes, and words another window typed inside them, for everyone (27)', async () => {
    const { world, pipeline, unlocked, refused, undo, seen } = refusing()
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
    await world.advance(2000)

    expect([world.html(), applyUnlock(world.peers.get('b')!.doc, unlocked()!), unlocked()?.notice, world.saves.length]).toEqual(['<p>Start</p>', '<p>Start</p>', 'Edit access removed', 0])
  })

  test('heard from a server that names no reason, still takes that typist\'s unsaved changes out as a refusal', async () => {
    const { world, pipeline, unlocked, refused, undo, seen } = refusing()
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen, [], undefined)
    await world.advance(2000)

    expect([world.html(), unlocked()?.notice]).toEqual(['<p>Start</p>', 'Edit access removed'])
  })

  test('takes them out even when that can\'t be saved, so no later save puts them back', async () => {
    const { world, pipeline, refused, undo, seen } = refusing()
    world.core.writeRow = async () => 'refused'
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
    await world.advance(2000)

    expect(world.html()).toBe('<p>Start</p>')
  })

  test('the window whose words a refuse took out is sent them in the prior, so it gets the conflict message, saved or not (27)', async () => {
    const { world, pipeline, unlocked, refused, undo, seen } = refusing()
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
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
    const seen = Y.encodeSnapshot(Y.snapshot(copy))
    copy.transact(() => copy.getXmlFragment('default').delete(1, 1))
    world.state.typist = { server: 'b', conn: 'b1' }
    pipeline.refuse('a1', [a.doc.clientID], Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc)), seen)
    await world.advance(2000)

    expect([world.html(), world.saves.map(({ html, holder }) => [html, holder])]).toEqual(['<p>Start kept</p>', [['<p>Start kept</p>', { server: 'b', conn: 'b1' }]]])
  })

  function refusal(world: ReturnType<typeof ready>['world'], html: string) {
    const copy = docOf(Y.encodeStateAsUpdate(world.doc))
    const seen = Y.encodeSnapshot(Y.snapshot(copy))
    copy.transact(() => texts.replace(copy, html))
    return { undo: Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc)), seen }
  }

  test('a refusal\'s undo built before a later op\'s edit takes the typing out and puts back nothing that op removed', async () => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Mine</p>')
    const { undo, seen } = refusal(world, '<p>Start</p>')
    world.onGo = () => {}
    world.start(restore())
    await world.advance(100)
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Restored</p>' })
    world.done('op-1', true)
    await world.advance(2000)

    expect([world.html(), world.of('lock').map(({ opId }) => opId.split(' ')[0])]).toEqual(['<p>Restored</p>', ['op-1', 'refuse']])
  })

  test('a refusal built on a copy without the text as this owner loaded it takes the typing out and puts back nothing', async () => {
    const world = createOpsWorld()
    const a = world.peers.get('a')!
    a.type('<p>Mine</p>')
    const { undo, seen } = refusal(world, '<p>Start</p>')
    world.doc.transact(() => texts.replace(world.doc, '<p>Restored</p>'), 'seed')
    world.room.saved = { y: Y.encodeStateAsUpdate(world.doc), snapshot: Y.snapshot(world.doc), html: '<p>Restored</p>' }
    const pipeline = world.attach(createPipeline(world.core))
    pipeline.open()
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    await world.advance(2000)

    expect([world.html(), world.of('lock').length]).toEqual(['<p>Restored</p>', 1])
  })

  test('a refusal built on a copy without the text as this owner loaded it, of words typed and erased again, leaves nothing in the room that a window\'s sync would be refused for', async () => {
    const world = createOpsWorld()
    const a = world.peers.get('a')!
    a.type('<p>Mine</p>')
    const copy = docOf(Y.encodeStateAsUpdate(world.doc))
    const seen = Y.encodeSnapshot(Y.snapshot(copy))
    copy.transact(() => texts.replace(copy, '<p>Start again</p>'))
    copy.transact(() => texts.replace(copy, '<p>Start</p>'))
    const undo = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc))
    world.doc.transact(() => texts.replace(world.doc, '<p>Restored</p>'), 'seed')
    world.room.saved = { y: Y.encodeStateAsUpdate(world.doc), snapshot: Y.snapshot(world.doc), html: '<p>Restored</p>' }
    const pipeline = world.attach(createPipeline(world.core))
    pipeline.open()
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    await world.advance(2000)
    const joining = docOf(Y.encodeStateAsUpdate(world.doc))

    expect([world.html(), acceptedIfWhole(world.doc, Y.encodeStateAsUpdate(joining, Y.encodeStateVector(world.doc))) !== undefined]).toEqual(['<p>Restored</p>', true])
  })

  test('two refusals of one typist folded into one put back nothing when either was built on a copy without the text as this owner loaded it', async () => {
    const world = createOpsWorld()
    const a = world.peers.get('a')!
    a.type('<p>Mine</p>')
    const { undo, seen } = refusal(world, '<p>Start</p>')
    const pipeline = world.attach(createPipeline(world.core))
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    pipeline.refuse('a1', [a.doc.clientID], new Uint8Array(), Y.encodeSnapshot(Y.snapshot(new Y.Doc())))
    pipeline.open()
    await world.advance(2000)

    expect([world.html(), world.of('lock').length]).toEqual([null, 1])
  })

  test('a refusal whose snapshot can\'t be read still takes the typing out, and puts back nothing', async () => {
    const { world, pipeline } = ready()
    const a = world.peers.get('a')!
    a.type('<p>Mine</p>')
    const { undo } = refusal(world, '<p>Start</p>')
    pipeline.refuse('a1', [a.doc.clientID], undo, new Uint8Array([1, 2, 3]))
    await world.advance(2000)

    expect([world.html(), world.of('lock').length]).toEqual([null, 1])
  })

  test('a refusal built on all the last op put in takes the typing out and puts back what the typist erased', async () => {
    const { world, pipeline } = ready()
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Restored</p>' })
      world.done(opId, true, person)
    }
    world.start(restore())
    await world.advance(2000)
    const a = world.peers.get('a')!
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    a.type('<p>Mine</p>')
    const { undo, seen } = refusal(world, '<p>Restored</p>')
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    await world.advance(2000)

    expect([world.html(), world.of('lock').map(({ opId }) => opId.split(' ')[0])]).toEqual(['<p>Restored</p>', ['op-1', 'refuse']])
  })

  function publishingWhileRefused(also?: string) {
    const made = refusing({ draft: DRAFT })
    const { world } = made
    also && made.other.type(also)
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { draft: false, version: 2, html: world.api.get(DRAFT)!.html })
      world.done(opId, true, person)
    }
    world.peers.get('b')!.ackAfter = 1000
    world.start(publish())
    return made
  }

  test('a refusal heard after an op locked but before its save is taken into that op, so it saves and publishes without the refused person\'s typing', async () => {
    const { world, pipeline, refused, undo, seen } = publishingWhileRefused()
    await world.advance(500)
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
    await world.advance(3000)

    expect([world.saves.map(({ html }) => html), world.api.get(LIVE)!.html, world.html(), world.of('lock').map(({ opId }) => opId)]).toEqual([['<p>Start</p>'], '<p>Start</p>', '<p>Start</p>', ['op-1']])
  })

  test('a refusal taken into an op unlocks with its cut save as base and its take-out apart, so the windows whose words it took out get the conflict message', async () => {
    const { world, pipeline, refused, other, own, undo, seen } = publishingWhileRefused('<p>Start more</p><p>Refused other words</p>')
    const atLock = docOf(Y.encodeStateAsUpdate(other.doc))
    await world.advance(500)
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
    await world.advance(3000)
    const [unlock, ...more] = world.of('unlock')

    expect([more.length, unlock!.changed, Y.equalSnapshots(Y.decodeSnapshot(unlock!.base), Y.decodeSnapshot(world.saves[0]!.input.snapshot)), own.lostAt(unlock!.sv, unlock!.base, unlock!.edit, atLock, unlock!.takeOut), applyUnlock(other.doc, unlock!)]).toEqual([0, true, true, true, '<p>Start more</p>'])
  })

  test('a Keep mine with a refusal taken in gives no conflict message for words its cut save holds', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    const [a, b] = [world.peers.get('a')!, world.peers.get('b')!]
    const from = world.room.saved.y
    a.type('<p>Start</p><p>Refused</p>')
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    const own = ownChanges(b.doc, origin => origin === 'sync')
    b.type('<p>Start kept</p><p>Refused</p>')
    const copy = docOf(Y.encodeStateAsUpdate(world.doc))
    const seen = Y.encodeSnapshot(Y.snapshot(copy))
    copy.transact(() => copy.getXmlFragment('default').delete(1, 1))
    const undo = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc))
    const atLock = docOf(Y.encodeStateAsUpdate(b.doc))
    b.ackAfter = 1000
    world.start(keepOf('<p>Mine</p>', from), { server: 'b', conn: 'b-keeper' })
    await world.advance(500)
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    await world.advance(3000)
    const unlock = world.of('unlock')[0]!

    expect([world.html(), unlock.changed, own.lostAt(unlock.sv, unlock.base, unlock.edit, atLock, unlock.takeOut)]).toEqual(['<p>Mine</p>', true, false])
  })

  test('two refusals taken into one op send both take-outs in its unlock', async () => {
    const made = ready({ draft: DRAFT, servers: ['a', 'b'] })
    const { world, pipeline } = made
    const [a, b] = [world.peers.get('a')!, world.peers.get('b')!]
    a.type('<p>Start</p><p>One</p><p>Two</p>')
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(world.doc), 'sync')
    b.type('<p>Start</p><p>One b1</p><p>Two b2</p>')
    const atLock = docOf(Y.encodeStateAsUpdate(world.doc))
    const seen = Y.encodeSnapshot(Y.snapshot(atLock))
    const without = (index: number) => {
      const copy = docOf(Y.encodeStateAsUpdate(world.doc))
      copy.transact(() => copy.getXmlFragment('default').delete(index, 1))
      return Y.encodeStateAsUpdate(copy, Y.encodeStateVector(world.doc))
    }
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { draft: false, version: 2, html: world.api.get(DRAFT)!.html })
      world.done(opId, true, person)
    }
    b.ackAfter = 1000
    world.start(publish())
    await world.advance(500)
    pipeline.refuse('a1', [a.doc.clientID], without(1), seen)
    pipeline.refuse('a2', [a.doc.clientID], without(2), seen)
    await world.advance(3000)
    const unlock = world.of('unlock')[0]!
    const outOnly = Y.createDocFromSnapshot(atLock, Y.createSnapshot(Y.decodeSnapshot(unlock.takeOut).ds, Y.decodeStateVector(Y.encodeStateVector(atLock))))

    expect([world.html(), texts.toHtml(outOnly), world.of('lock').map(({ opId }) => opId)]).toEqual(['<p>Start</p>', '<p>Start</p>', ['op-1']])
  })

  test('a refusal taken into an op, built on a copy without the text as this owner loaded it, puts back nothing', async () => {
    const world = createOpsWorld({ draft: DRAFT, servers: ['a', 'b'] })
    const a = world.peers.get('a')!
    a.type('<p>Mine</p>')
    const { undo, seen } = refusal(world, '<p>Start</p>')
    world.doc.transact(() => texts.replace(world.doc, '<p>Restored</p>'), 'seed')
    world.room.saved = { y: Y.encodeStateAsUpdate(world.doc), snapshot: Y.snapshot(world.doc), html: '<p>Restored</p>' }
    world.room.target = { ...world.room.target, html: '<p>Restored</p>' }
    world.api.set(DRAFT, { draft: true, version: 1, html: '<p>Restored</p>' })
    world.api.set(LIVE, { draft: false, version: 1, html: '<p>Restored</p>' })
    const pipeline = world.attach(createPipeline(world.core))
    pipeline.open()
    world.peers.get('b')!.ackAfter = 1000
    world.start(publish())
    await world.advance(500)
    pipeline.refuse('a1', [a.doc.clientID], undo, seen)
    await world.advance(3000)

    expect([world.saves[0]?.html, world.html(), world.of('lock').map(({ opId }) => opId)]).toEqual(['<p>Restored</p>', '<p>Restored</p>', ['op-1']])
  })

  test('a refusal taken into another refusal\'s op is saved with it', async () => {
    const { world, pipeline, refused, undo, seen } = refusing()
    world.peers.get('b')!.ackAfter = 1000
    pipeline.refuse('x1', [], new Uint8Array(), new Uint8Array())
    await world.advance(500)
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
    await world.advance(3000)

    expect([world.writes.map(({ html }) => html), world.html(), world.of('lock').length]).toEqual([['<p>Start</p>'], '<p>Start</p>', 1])
  })

  test('a Keep mine chosen by someone refused before its save never puts their words back', async () => {
    const { world, pipeline, refused, undo, seen } = refusing()
    const before = world.room.saved.y
    world.peers.get('b')!.ackAfter = 1000
    world.start(keepOf('<p>Start</p><p>Refused words</p>', world.room.saved.y), { server: 'a', conn: 'a1' })
    await world.advance(500)
    pipeline.refuse('a1', [refused.doc.clientID], undo, seen)
    await world.advance(3000)
    const unlocked = world.of('unlock').map(({ opId, changed }) => [opId, changed])
    world.start(keepOf('<p>Mine</p>', before), { opId: 'keep-2', server: 'b', conn: 'b-keeper' })
    await world.advance(3000)

    expect([world.html(), unlocked, world.of('fail').map(({ opId, reason }) => [opId, reason])]).toEqual(['<p>Start</p>', [['op-1', true]], [['op-1', 'refused'], ['keep-2', MISSED_AN_OP]]])
  })

  test('a refused typist with no unsaved changes changes nothing and notices nobody', async () => {
    const { world, pipeline, unlocked } = ready()
    const before = Y.encodeStateVector(world.doc)
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    await world.advance(2000)

    expect([Y.encodeStateVector(world.doc), unlocked()?.notice, world.writes]).toEqual([before, undefined, []])
  })
})

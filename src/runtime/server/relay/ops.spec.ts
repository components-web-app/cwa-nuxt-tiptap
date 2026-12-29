import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { deferred } from '../../../../test/utils/deferred'
import { createRelayWorld, LIVE, roomAt, SITE, textIn, typeInto } from '../../../../test/utils/relay-world'
import type { RelayWorld } from '../../../../test/utils/relay-world'
import { encodeMessage } from '../../co-editing/protocol'
import { namesOf } from '../owner/names'
import { ANSWER_MS, RELAY_LOCK_MS } from './ops'

const ROOM = roomAt()
const lock = (world: RelayWorld, opId = 'op-1', until = 60_000) => world.say({ type: 'lock', opId, room: ROOM, until })

function editOf(doc: Y.Doc, words: string) {
  const owner = new Y.Doc()
  Y.applyUpdate(owner, Y.encodeStateAsUpdate(doc))
  const before = Y.encodeStateVector(owner)
  typeInto(owner, words)
  return { sv: Y.encodeStateVector(owner), edit: Y.encodeStateAsUpdate(owner, before) }
}

const unlockOf = (opId: string, { sv, edit }: { sv: Uint8Array, edit: Uint8Array }, more: { notice?: string, actor?: string, changed?: boolean, takeOut?: Uint8Array, deleted?: boolean } = {}) => ({ type: 'unlock' as const, opId, room: ROOM, ops: 1, changed: true, sv, edit, base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot), ...more })

const covers = (doc: Y.Doc, sv: Uint8Array) => [...Y.decodeStateVector(sv)].every(([client, clock]) => (Y.decodeStateVector(Y.encodeStateVector(doc)).get(client) ?? 0) >= clock)
const holdsAll = (sv: Uint8Array, doc: Y.Doc) => [...Y.decodeStateVector(Y.encodeStateVector(doc))].every(([client, clock]) => (Y.decodeStateVector(sv).get(client) ?? 0) >= clock)

describe('a text gone', () => {
  test('closes every window this relay holds on the text as gone, whichever gen it is on', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    const other = await world.open({ gen: 1 })

    await world.say({ type: 'gone' })

    expect([alice.closed, bob.closed, other.closed]).toEqual(['gone', 'gone', 'gone'])
  })
})

describe('a relay\'s part in a lock', () => {
  test('passes the lock to its windows in that room, and acks once each answer is covered by its doc, with its doc\'s state vector', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()

    await lock(world)
    alice.locked('op-1')
    await world.advance(0)
    const early = world.of('ack').length
    bob.locked('op-1')
    await world.advance(0)

    const [ack] = world.of('ack')
    expect([alice.told('lock').length, bob.told('lock').length, early, ack?.conns.sort(), ack && Y.decodeStateVector(ack.sv)]).toEqual([1, 1, 0, [alice.id, bob.id].sort(), Y.decodeStateVector(Y.encodeStateVector(world.roomDoc()))])
  })

  test('with no doc for the lock\'s room, acks it at once, for no windows, with an empty state vector', async () => {
    const world = await createRelayWorld()
    await world.open({ gen: 1 })

    await lock(world)
    await world.advance(0)

    const [ack] = world.of('ack')
    expect([world.of('ack').length, ack?.conns, ack && Y.decodeStateVector(ack.sv)]).toEqual([1, [], new Map()])
  })

  test('waits until its doc holds the typing a window\'s locked answer covers, even when that typing reaches it after the answer', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world)
    alice.offline()
    alice.type('late')
    alice.locked('op-1')
    await world.advance(500)
    const early = world.of('ack').length

    alice.online()
    await world.advance(0)

    const [ack] = world.of('ack')
    expect([early, ack?.conns, ack && holdsAll(ack.sv, alice.doc), textIn(world.roomDoc())]).toEqual([0, [alice.id], true, 'late'])
  })

  test('waits until its doc holds an erase a window\'s locked answer names, even when only the erase reaches it after the answer, and acks with its doc\'s snapshot', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.type('kept gone')
    await world.advance(0)
    await lock(world)
    alice.offline()
    ;((alice.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(4, 5)
    alice.locked('op-1')
    await world.advance(500)
    const early = world.of('ack').length

    alice.online()
    await world.advance(0)

    const [ack] = world.of('ack')
    expect([early, ack?.conns, ack && Y.equalSnapshots(Y.decodeSnapshot(ack.seen), Y.snapshot(world.roomDoc())), textIn(world.roomDoc())]).toEqual([0, [alice.id], true, 'kept'])
  })

  test('11: a window that does not answer the lock in 1.5 s is cut, its session closed, and the ack leaves it out', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    await lock(world)
    alice.locked('op-1')

    await world.advance(ANSWER_MS - 1)
    const early = [bob.closed, world.of('ack').length]
    await world.advance(1)

    expect([early, bob.closed, alice.closed, world.of('ack').map(({ conns }) => conns)]).toEqual([[undefined, 0], 'cut', undefined, [[alice.id]]])
  })

  test('a window whose answer its doc never covers in 1.5 s is cut too', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world)
    alice.offline()
    alice.type('never')
    alice.locked('op-1')

    await world.advance(ANSWER_MS)

    expect([alice.closed, world.of('ack').map(({ conns }) => conns), textIn(world.roomDoc())]).toEqual(['cut', [[]], ''])
  })

  test('a window that leaves during the lock is no longer waited for', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    await lock(world)
    alice.locked('op-1')
    bob.close()
    await world.advance(0)

    expect(world.of('ack').map(({ conns }) => conns)).toEqual([[alice.id]])
  })

  test('with no window in the room, it acks at once with its doc\'s state vector', async () => {
    const world = await createRelayWorld()
    const alice = await world.open({ gen: 1 })
    await lock(world)

    expect([world.of('ack').map(({ conns }) => conns), alice.told('lock')]).toEqual([[[]], []])
  })

  test('acks an op once, however often its lock is renewed, and tells each renewal to its windows', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world, 'op-1', 60_000)
    alice.locked('op-1')
    await world.advance(0)
    await lock(world, 'op-1', 65_000)
    await lock(world, 'op-1', 65_000)

    expect([world.of('ack').length, alice.told('lock').map(({ until }) => until), alice.closed]).toEqual([1, [60_000, 65_000], undefined])
  })

  test('14: a window that joins during a lock is sent the lock, and the ack waits until its typing is covered', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world)
    const late = await world.open()
    alice.locked('op-1')
    await world.advance(0)
    const early = world.of('ack').length
    late.offline()
    late.type('joined')
    late.locked('op-1')
    late.online()
    await world.advance(0)

    const [ack] = world.of('ack')
    expect([late.told('lock').map(({ opId }) => opId), early, ack?.conns.sort(), ack && holdsAll(ack.sv, late.doc)]).toEqual([['op-1'], 0, [alice.id, late.id].sort(), true])
  })

  test('a window that joins during a lock and does not answer in 1.5 s is cut', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world)
    alice.locked('op-1')
    await world.advance(0)
    const late = await world.open()

    await world.advance(ANSWER_MS)

    expect([late.told('lock').length, late.closed, alice.closed]).toEqual([1, 'cut', undefined])
  })

  test('the owner\'s cut closes the sessions it names on this server', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    await lock(world)

    await world.say({ type: 'cut', opId: 'op-1', conns: [bob.id, 'b:other'] })

    expect([alice.closed, bob.closed]).toEqual([undefined, 'cut'])
  })
})

describe('a relay\'s part in an unlock', () => {
  test('15: applies the op\'s edit to its doc before releasing its windows, even when Redis never brought it', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    typeInto(alice.doc, 'Start')
    await lock(world)
    alice.locked('op-1')
    await world.advance(0)
    const op = editOf(world.roomDoc(), ' edited')
    const held: boolean[] = []
    const push = alice.inbox.push.bind(alice.inbox)
    alice.inbox.push = (...messages) => {
      messages.forEach(message => message.type === 'unlock' && held.push(covers(world.roomDoc(), message.sv)))
      return push(...messages)
    }

    await world.say(unlockOf('op-1', op))

    expect([held, textIn(world.roomDoc()), textIn(alice.doc)]).toEqual([[true], 'Start edited', 'Start edited'])
  })

  test('passes the unlock on with its edit, state vector, base, prior, op count and whether it changed the text, and its notice to every window but the one that started the op', async () => {
    const world = await createRelayWorld()
    const actor = await world.open({ cookie: 'session=actor' })
    const other = await world.open({ cookie: 'session=other' })
    const op = editOf(world.roomDoc(), 'Restored')

    await world.say(unlockOf('op-1', op, { notice: 'Restored by Ann', actor: actor.id, changed: false }))

    const [mine] = actor.told('unlock')
    const [theirs] = other.told('unlock')
    expect([mine?.notice, theirs?.notice, theirs?.ops, theirs && [...theirs.edit], theirs && [...theirs.sv], mine?.changed, theirs?.changed]).toEqual([undefined, 'Restored by Ann', 1, [...op.edit], [...op.sv], false, false])
  })

  test('the notice reaches the other windows of whoever started the op, so their text never changes unexplained', async () => {
    const world = await createRelayWorld()
    const actor = await world.open({ cookie: 'session=actor' })
    const sibling = await world.open({ cookie: 'session=actor' })

    await world.say(unlockOf('op-1', editOf(world.roomDoc(), 'Live'), { notice: 'Deleted by Ann', actor: actor.id }))

    expect([actor.told('unlock')[0]?.notice, sibling.told('unlock')[0]?.notice]).toEqual([undefined, 'Deleted by Ann'])
  })

  test('says a Delete deleted the draft to every window but the one that started it, its person\'s other windows too, so keys held there go to the conflict message and the deleter\'s own go in', async () => {
    const world = await createRelayWorld()
    const actor = await world.open({ cookie: 'session=actor' })
    const sibling = await world.open({ cookie: 'session=actor' })
    const other = await world.open({ cookie: 'session=other' })

    await world.say(unlockOf('op-1', editOf(world.roomDoc(), 'Live'), { notice: 'Deleted by Ann', actor: actor.id, deleted: true }))
    await world.say(unlockOf('op-2', editOf(world.roomDoc(), 'Restored'), { notice: 'Restored by Ann' }))

    const deletedIn = (window: typeof actor) => window.told('unlock').map(unlock => unlock.deleted)
    expect([deletedIn(actor), deletedIn(sibling), deletedIn(other)]).toEqual([[undefined, undefined], [true, undefined], [true, undefined]])
  })

  test('passes the unlock\'s take-out on to every window', async () => {
    const world = await createRelayWorld()
    const window = await world.open({ cookie: 'session=other' })
    const takeOut = Y.encodeSnapshot(Y.createSnapshot(Y.createDeleteSet(), new Map([[7, 3]])))

    await world.say(unlockOf('op-1', editOf(world.roomDoc(), 'Restored'), { takeOut }))

    expect([...window.told('unlock')[0]!.takeOut]).toEqual([...takeOut])
  })

  test('tells its windows an unlock and the next op\'s lock in the order it heard them, while the unlock still waits for its flush', async () => {
    const flushed = deferred()
    const world = await createRelayWorld({ flush: () => flushed.promise })
    const alice = await world.open()
    await lock(world, 'op-1')
    alice.locked('op-1')
    await world.say(unlockOf('op-1', editOf(world.roomDoc(), 'One')))
    await lock(world, 'op-2')
    await world.say({ type: 'saved', room: ROOM, version: 2, snapshot: Y.encodeSnapshot(Y.emptySnapshot) })

    flushed.resolve()
    await world.advance(0)

    expect(alice.inbox.map(message => `${message.type} ${'opId' in message ? message.opId : ''}`)).toEqual(['lock op-1', 'unlock op-1', 'lock op-2', 'saved '])
  })

  test('a lock heard again after its unlock locks nobody', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world, 'op-1', 60_000)
    alice.locked('op-1')
    await world.say(unlockOf('op-1', editOf(world.roomDoc(), 'Done')))

    await lock(world, 'op-1', 65_000)

    expect(alice.told('lock').map(({ until }) => until)).toEqual([60_000])
  })

  test('a window joining a text whose lock this relay never heard, though the owner stored it, is locked, and so is every window already in the room', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await world.redis.client('owner:store').set(namesOf({ site: SITE, iri: LIVE, field: 'html' }).lock, encodeMessage('op', { type: 'lock', opId: 'op-1', room: ROOM, until: 60_000, term: 1 }))

    const bob = await world.open()

    expect([alice.told('lock').map(({ opId }) => opId), bob.told('lock').map(({ opId }) => opId)]).toEqual([['op-1'], ['op-1']])
  })

  test('passes each unlock on once', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const op = editOf(world.roomDoc(), 'Once')

    await world.say(unlockOf('op-1', op))
    await world.say(unlockOf('op-1', op))

    expect(alice.told('unlock')).toHaveLength(1)
  })

  test('a window that answered the lock and then is released is no longer waited for or cut', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lock(world)
    await world.say(unlockOf('op-1', editOf(world.roomDoc(), 'x')))

    await world.advance(RELAY_LOCK_MS + ANSWER_MS)

    expect(alice.closed).toBeUndefined()
  })

  test('a lock for another op while it holds one whose unlock it missed ends that one as expired, so a window joining then is locked by the new op alone', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const elsewhere = await world.open({ gen: 1 })
    await lock(world, 'op-1')
    alice.locked('op-1')

    await lock(world, 'op-2')
    const late = await world.open()

    expect([alice.closed, elsewhere.closed, late.told('lock').map(({ opId }) => opId)]).toEqual(['expired', undefined, ['op-2']])
  })

  test('a lock older than the newest it heard on the text, by term and then until, locks nobody and ends no other lock, while a newer term\'s lock with an earlier until is taken', async () => {
    const late = await createRelayWorld()
    const alice = await late.open()
    await lock(late, 'op-2', 60_000)
    await lock(late, 'op-1', 59_999)
    const older = await createRelayWorld()
    const bob = await older.open()
    await older.say({ type: 'lock', opId: 'op-2', room: ROOM, until: 60_000 }, 2)
    await older.say({ type: 'lock', opId: 'op-1', room: ROOM, until: 90_000 }, 1)
    const newer = await createRelayWorld()
    const carol = await newer.open()
    await newer.say({ type: 'lock', opId: 'op-1', room: ROOM, until: 60_000 }, 1)
    await newer.say({ type: 'lock', opId: 'op-2', room: ROOM, until: 30_000 }, 2)

    expect([alice, bob, carol].map(one => [one.told('lock').map(({ opId }) => opId), one.closed])).toEqual([[['op-2'], undefined], [['op-2'], undefined], [['op-1', 'op-2'], 'expired']])
  })

  test('a lock that expires with no renewal or unlock ends each of its windows\' joins, rather than unlocking them in place', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const elsewhere = await world.open({ gen: 1 })
    await lock(world)
    alice.locked('op-1')

    await world.advance(RELAY_LOCK_MS - 1)
    const early = alice.closed
    await world.advance(1)

    expect([early, alice.closed, alice.told('unlock'), elsewhere.closed]).toEqual([undefined, 'expired', [], undefined])
  })
})

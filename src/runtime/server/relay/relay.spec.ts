import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { deferred } from '../../../../test/utils/deferred'
import { REDIS } from '../../../../test/utils/fake-rooms'
import { createRelayWorld, LIVE, roomAt, SITE, textIn } from '../../../../test/utils/relay-world'
import type { RelayWindow, RelayWorld } from '../../../../test/utils/relay-world'
import { afterUnheld } from '../../co-editing/after-op'
import { windowLock } from '../../co-editing/lock'
import { ownChanges } from '../../co-editing/own-changes'
import { encodeMessage } from '../../co-editing/protocol'
import type { Messages } from '../../co-editing/protocol'
import { personKey } from '../access/access'
import { MISDIRECTED } from '../linking/relay-write'
import { RENEW_MS } from '../owner/lease'
import { namesOf } from '../owner/names'
import type { ApiFetch } from '../owner/ports'
import type { createHellos } from './hello'
import type { RelayOps } from './ops'
import { LEAVING_MS } from './relay'
import { PRESENCE_MS } from './presence'
import { hearWindow } from './windows'
import type { Window } from './windows'

const HERE = (server: string) => `${SITE}:here:${LIVE}#html:${server}`

describe('presence', () => {
  test('a relay writes which of its windows are in which room, renews it, and tells the owner', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const stored = await world.redis.client('test').get(HERE('a'))
    await world.advance(RENEW_MS)

    expect([JSON.parse(stored!), world.of('here').at(-1)?.conns, world.of('here').length >= 2]).toEqual([{ [alice.id]: alice.room }, { [alice.id]: alice.room }, true])
  })

  test('a relay with no window left tells the owner it holds none, and stops renewing', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.close()
    await world.advance(0)
    const told = world.of('here').length
    await world.advance(PRESENCE_MS * 2)

    expect([world.of('here').at(-1)?.conns, world.of('here').length, await world.redis.client('test').get(HERE('a'))]).toEqual([{}, told, null])
  })

  test('a relay with no window left writes at once that it holds none, so no owner waits for its ack', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.close()
    await world.advance(0)

    expect(await world.redis.client('test').get(HERE('a'))).toBe('{}')
  })

  test('a relay whose last window is refused tells the owner, after the refusal, that it holds none', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 403, headers: {}, body: {} }))
    const world = await createRelayWorld({ fetch })
    const alice = await world.open()
    alice.type('refused')
    await world.advance(0)
    const told = world.heard.length

    await world.relay().run(alice.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(0)

    expect(world.heard.slice(told).map(message => message.type === 'here' ? [message.type, message.conns] : [message.type])).toEqual([['refused'], ['here', {}], ['barred']])
  })

  test('a relay takes the lease of a text nobody owns', async () => {
    const world = await createRelayWorld()
    await world.open()

    expect(world.owned).toEqual(['a'])
  })

  test('13: a relay that loses Redis closes every session it holds, well within the presence TTL', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    world.redis.down = true

    await world.advance(RENEW_MS)

    expect([alice.closed, bob.closed, RENEW_MS < PRESENCE_MS / 2 + 1]).toEqual(['redis', 'redis', true])
  })

  test('13: a relay whose Redis subscriber reconnects closes every session it holds, so each window rejoins with what it missed', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    world.redis.disconnect(name => name === 'a:subscriber')
    await world.advance(1000)
    const away = [alice.closed, bob.closed]

    world.redis.reconnect(name => name === 'a:subscriber')
    await world.advance(0)

    expect([away, alice.closed, bob.closed]).toEqual([[undefined, undefined], 'redis', 'redis'])
  })

  async function lockedThenGap(world: RelayWorld, room: string, kept: boolean, unread = false) {
    const lock = { type: 'lock' as const, opId: 'op-1', room, until: 60_000, term: 1 }
    await world.redis.client('owner:lock').set(namesOf(world.text).lock, encodeMessage('op', lock), 'PX', 60_000)
    await world.say(lock)
    world.redis.disconnect(name => name === 'a:subscriber')
    kept || await world.redis.client('owner:lock').set(namesOf(world.text).lock, '', 'PX', 1)
    await world.say({ type: 'unlock', opId: 'op-1', room, ops: 1, changed: false, sv: Y.encodeStateVector(world.roomDoc()), edit: new Uint8Array([0, 0]), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot) })
    unread && world.redis.disconnect(name => name === 'a:redis')
    world.redis.reconnect(name => name === 'a:subscriber')
    await world.advance(10)
    world.redis.reconnect(name => name === 'a:redis')
  }

  test('a relay whose subscriber reconnects after Redis dropped an unlock ends that lock at once, so no window rejoining is locked by it', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await lockedThenGap(world, alice.room, false)

    const back = await world.open()

    expect([alice.closed, back.told('lock')]).toEqual(['redis', []])
  })

  test('a relay whose subscriber reconnects keeps a lock Redis still holds, and locks a window rejoining with it', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await world.relay().join({ id: 'a:admin', text: world.text, iri: LIVE, room: alice.room, cookie: 'admin', user: '/_api/users/admin', canWrite: true })
    await lockedThenGap(world, alice.room, true)

    const back = await world.open()

    expect([alice.closed, back.told('lock').map(({ opId }) => opId)]).toEqual(['redis', ['op-1']])
  })

  test('a relay whose subscriber reconnects but cannot read the lock from Redis keeps the locks it holds', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await world.relay().join({ id: 'a:admin', text: world.text, iri: LIVE, room: alice.room, cookie: 'admin', user: '/_api/users/admin', canWrite: true })
    await lockedThenGap(world, alice.room, false, true)

    const back = await world.open()

    expect(back.told('lock').map(({ opId }) => opId)).toEqual(['op-1'])
  })

  test('13: losing Redis as the linking notices it closes every session at once', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()

    world.relay().lost()

    expect(alice.closed).toBe('redis')
  })
})

describe('typing and leaving', () => {
  test('a window\'s typing is claimed to the owner as that window\'s, in its room', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()

    alice.type('typed')
    await world.advance(0)

    expect(world.of('typed').map(({ conn, room, server }) => ({ conn, room, server }))).toEqual([{ conn: alice.id, room: alice.room, server: 'a' }])
  })

  test('a save covering a window\'s typing ends its claim, telling the owner it typed nothing since, and typing after it claims again', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.type('one')
    await world.advance(0)

    await world.say({ type: 'saved', room: alice.room, version: 2, snapshot: Y.encodeSnapshot(Y.snapshot(world.roomDoc())) })
    const claimed = world.relay().claimed(alice.id)
    alice.type('two')
    await world.advance(0)

    expect([claimed, world.relay().claimed(alice.id), world.of('typed').map(({ credit }) => Y.decodeSnapshot(credit).sv.size)]).toEqual([false, true, [1, 0, 1]])
  })

  test('a save tells each window in its room the save\'s snapshot as its base, and none in another room', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    const snapshot = Y.encodeSnapshot(Y.snapshot(world.roomDoc()))

    await world.say({ type: 'saved', room: alice.room, version: 2, snapshot })
    await world.say({ type: 'saved', room: roomAt(1), version: 3, snapshot: Y.encodeSnapshot(Y.emptySnapshot) })

    expect([alice.told('saved'), bob.told('saved')]).toEqual([[{ type: 'saved', base: snapshot }], [{ type: 'saved', base: snapshot }]])
  })

  test('a refused person\'s earlier connection, still in its leaving grace, never saves with their cookie, and its unsaved typing is taken out too', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: {} }))
    const world = await createRelayWorld({ fetch })
    const earlier = await world.open({ cookie: 'session=alice' })
    const other = await world.open({ cookie: 'session=bob' })
    const otherLeaving = await world.open({ cookie: 'session=bob' })
    const tab = await world.open({ cookie: 'session=alice' })
    other.type('bob ')
    otherLeaving.type('carol ')
    earlier.type('before ')
    await world.advance(0)
    earlier.close()
    otherLeaving.close()
    await world.advance(0)
    const later = await world.open({ cookie: 'session=alice' })
    later.type('after ')
    await world.advance(0)

    world.relay().refuse(later.id)
    world.relay().refuse(later.id)
    await world.advance(0)
    const answer = await world.relay().run(earlier.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    const still = await world.relay().run(otherLeaving.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    const open = await world.relay().run(tab.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(world.roomDoc()))
    world.of('refused').forEach(({ undo }) => undo.length && Y.applyUpdate(room, undo))

    expect([answer.status, still.status, open.status, fetch.mock.calls.length, world.of('refused').map(({ conn }) => conn).sort(), room.getXmlFragment('default').toString()]).toEqual([MISDIRECTED, 200, 200, 2, [earlier.id, later.id].sort(), expect.not.stringMatching(/before|after/)])
    expect(room.getXmlFragment('default').toString()).toMatch(/bob.*carol|carol.*bob/)
  })

  test('a person refused while a window of theirs is still coming in has their window still leaving the text let go, so nothing more is saved as them', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: {} }))
    const world = await createRelayWorld({ fetch })
    const earlier = await world.open({ cookie: 'session=alice' })
    earlier.type('before ')
    await world.advance(0)
    earlier.close()
    await world.advance(0)
    await world.open({ cookie: 'session=alice', joining: window => world.relay().refuse(window.id, { text: world.text, person: personKey(SITE, 'session=alice') }) })
    world.relay().refuse('not-in-yet', { text: world.text, person: personKey(SITE, 'session=alice') })
    await world.advance(0)
    const answer = await world.relay().run(earlier.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)

    expect([answer.status, fetch.mock.calls.length, world.of('refused').map(({ conn }) => conn)]).toEqual([MISDIRECTED, 0, [earlier.id]])
  })

  test('a person refused on one server has their window still leaving the text on another let go, so nothing more is saved as them', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: {} }))
    const world = await createRelayWorld({ servers: ['a', 'b'], fetch })
    const leaving = await world.open({ server: 'b', cookie: 'session=alice' })
    const stays = await world.open({ server: 'a', cookie: 'session=bob' })
    const refused = await world.open({ server: 'a', cookie: 'session=alice' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    leaving.type('before ')
    await world.advance(0)
    leaving.close()
    await world.advance(0)
    const from = world.heard.length

    world.relay('a').refuse(refused.id)
    await world.advance(0)
    const answer = await world.relay('b').run(leaving.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    const open = await world.relay('a').run(stays.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    const heard = world.heard.slice(from)

    expect([answer.status, open.status, fetch.mock.calls.length, heard.flatMap(message => message.type === 'refused' ? [message.conn] : []).sort(), heard.flatMap(message => message.type === 'here' ? [message.server] : []).sort()]).toEqual([MISDIRECTED, 200, 1, [leaving.id, refused.id].sort(), ['a', 'b']])
  })

  test('a person refused on one server keeps their open window on another until that window\'s own check, even when a save as it fails', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 503, headers: {}, body: {} }))
    const world = await createRelayWorld({ servers: ['a', 'b'], fetch })
    const open = await world.open({ server: 'b', cookie: 'session=alice' })
    const refused = await world.open({ server: 'a', cookie: 'session=alice' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    open.type('typed ')
    await world.advance(0)

    world.relay('a').refuse(refused.id)
    await world.advance(0)
    const answer = await world.relay('b').run(open.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(0)

    expect([answer.status, world.relay('b').holds(open.id), world.of('refused').map(({ conn }) => conn)]).toEqual([503, true, [refused.id]])
  })

  test('a connection refused in its leaving grace is refused once', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.type('leaving')
    await world.advance(0)
    alice.close()
    await world.advance(0)

    world.relay().refuse(alice.id)
    await world.advance(0)

    expect(world.of('refused').map(({ conn }) => conn)).toEqual([alice.id])
  })

  test('a window leaving with typing unsaved hands it to the owner to save as them', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.type('unsaved')
    await world.advance(0)

    alice.close()
    await world.advance(0)

    const [left] = world.of('left')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, left!.update)
    expect([left?.conn, left?.room, doc.getXmlFragment('default').toString().includes('unsaved')]).toEqual([alice.id, alice.room, true])
  })

  test('a rejoined window whose words the base in its hello holds is answered its flush at once, having told the owner it typed nothing', async () => {
    const world = await createRelayWorld()
    await world.open()
    await world.say({ type: 'saved', room: roomAt(), version: 2, snapshot: Y.encodeSnapshot(Y.emptySnapshot) })
    const alice = await world.open()
    alice.type('typed')
    await world.advance(0)
    alice.close()
    await world.advance(0)
    const back = await world.open({ doc: alice.doc })
    const claimed = world.relay().claimed(back.id)
    back.send({ type: 'hello' })
    await world.advance(0)
    const ask = world.of('ask').at(-1)!
    await world.say({ type: 'hello', id: ask.id, gen: 0, ops: 1, base: Y.encodeSnapshot(Y.snapshot(world.roomDoc())), holds: Y.encodeSnapshot(Y.emptySnapshot) })
    let answer: unknown = 'waiting'
    world.relay().flush(back.id).then(item => answer = item)
    await world.advance(0)
    const credit = world.of('typed').filter(({ conn }) => conn === back.id).at(-1)!.credit

    expect([claimed, answer, Y.decodeSnapshot(credit).sv.size]).toEqual([true, {}, 0])
  })

  test('a new owner is told again what each window has typed', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.type('typed')
    await world.advance(0)

    await world.say({ type: 'owner', server: 'b' }, 2)

    expect(world.of('typed').map(({ conn, term }) => [conn, term])).toEqual([[alice.id, 0], [alice.id, 2]])
  })

  test('a message from an older owner\'s term is ignored', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await world.say({ type: 'owner', server: 'b' }, 3)

    await world.say({ type: 'lock', opId: 'op-old', room: alice.room, until: 60_000 }, 2)

    expect(alice.told('lock')).toEqual([])
  })

  test('an older owner\'s unlocks reach its windows, though a newer owner spoke first and whether or not they still hold its lock, and nothing else of that owner\'s does', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await world.say({ type: 'lock', opId: 'op-old', room: alice.room, until: 60_000 }, 2)
    alice.locked('op-old')
    await world.say({ type: 'owner', server: 'b' }, 3)
    const unlock = (opId: string) => ({ type: 'unlock' as const, opId, room: alice.room, ops: 1, changed: true, sv: Y.encodeStateVector(world.roomDoc()), edit: Y.encodeStateAsUpdate(world.roomDoc()), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot) })

    await world.say({ type: 'lock', opId: 'op-old', room: alice.room, until: 65_000 }, 2)
    await world.say(unlock('op-other'), 2)
    await world.say(unlock('op-old'), 2)

    expect([alice.told('lock').map(({ until }) => until), alice.told('unlock').map(({ opId }) => opId)]).toEqual([[60_000], ['op-other', 'op-old']])
  })

  test('an older owner\'s unlock of an op leaves a newer owner\'s lock of that op to reach the windows', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    await world.say({ type: 'owner', server: 'b' }, 3)
    await world.say({ type: 'unlock', opId: 'keep-1', room: alice.room, ops: 1, changed: true, sv: Y.encodeStateVector(world.roomDoc()), edit: Y.encodeStateAsUpdate(world.roomDoc()), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot) }, 2)

    await world.say({ type: 'lock', opId: 'keep-1', room: alice.room, until: 60_000 }, 3)

    expect([alice.told('unlock').map(({ opId }) => opId), alice.told('lock').map(({ opId }) => opId)]).toEqual([['keep-1'], ['keep-1']])
  })
})

describe('refusals', () => {
  test('an older owner\'s unlock of a lock the relay never held leaves a refused typist\'s typing to go again to the next owner', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 403, headers: {}, body: {} }))
    const world = await createRelayWorld({ fetch })
    const alice = await world.open()
    const bob = await world.open()
    alice.type('refused')
    await world.advance(0)
    await world.relay().run(alice.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(0)
    await world.say({ type: 'owner', server: 'b' }, 3)

    await world.say({ type: 'unlock', opId: 'op-old', room: alice.room, ops: 1, changed: true, sv: Y.encodeStateVector(world.roomDoc()), edit: new Uint8Array([0, 0]), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot) }, 2)
    await world.say({ type: 'owner', server: 'c' }, 4)

    expect([bob.told('unlock').map(({ opId }) => opId), world.of('refused').length]).toEqual([['op-old'], 3])
  })

  test('a typist the API refuses is closed as refused, and its unsaved typing goes to the owner to take back out, again to each new owner until an op after it unlocks', async () => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 403, headers: {}, body: {} }))
    const world = await createRelayWorld({ fetch })
    const alice = await world.open()
    await world.open()
    alice.type('refused')
    await world.advance(0)

    await world.relay().run(alice.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(0)
    await world.say({ type: 'owner', server: 'b' }, 2)
    const again = world.of('refused').length
    await world.say({ type: 'lock', opId: 'op-refuse', room: alice.room, until: 60_000 }, 2)
    await world.say({ type: 'unlock', opId: 'op-refuse', room: alice.room, ops: 1, changed: true, sv: Y.encodeStateVector(world.roomDoc()), edit: new Uint8Array([0, 0]), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot) }, 2)
    await world.say({ type: 'owner', server: 'c' }, 3)

    expect([alice.closed, world.of('refused').map(({ conn, clientIds }) => [conn, clientIds]), again]).toEqual(['refused', [[alice.id, [alice.doc.clientID]], [alice.id, [alice.doc.clientID]]], 2])
  })
  test.each([
    ['is stored, never', 200, false],
    ['fails, once it has', 503, true],
    ['has no answer in the leaving grace, once that ends', 'none', true],
  ] as const)('a typist the API could not confirm has its unsaved typing sent to the owner to take back out at once, and that of its person\'s connection still leaving the text, whose leave save %s, with nobody barred', async (_, status, takenOut) => {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: status === 'none' ? 200 : status, headers: {}, body: {} }))
    const world = await createRelayWorld({ fetch })
    const earlier = await world.open({ cookie: 'session=alice' })
    const tab = await world.open({ cookie: 'session=alice' })
    await world.open({ cookie: 'session=bob' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    earlier.type('before ')
    await world.advance(0)
    earlier.close()
    await world.advance(0)
    tab.type('after ')
    await world.advance(0)
    const takenOutNow = () => world.of('refused').map(({ conn, why }) => [conn, why])

    world.relay().unconfirmed(tab.id)
    await world.advance(0)
    const atOnce = takenOutNow()
    const leaveSave = status === 'none' ? undefined : await world.relay().run(earlier.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(LEAVING_MS)

    expect([atOnce, leaveSave?.status, takenOutNow(), world.of('barred'), tab.closed]).toEqual([[[tab.id, 'unconfirmed']], status === 'none' ? undefined : status, [[tab.id, 'unconfirmed'], ...takenOut ? [[earlier.id, 'unconfirmed']] : []], [], 'closed'])
  })

  test('a typist the API could not confirm has their window still leaving the text, whose typing a save already holds, let go at the end of its grace with nothing sent to take out', async () => {
    const world = await createRelayWorld()
    const leaving = await world.open({ cookie: 'session=alice' })
    const tab = await world.open({ cookie: 'session=alice' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    leaving.type('before ')
    await world.advance(0)
    leaving.close()
    await world.advance(0)
    await world.say({ type: 'saved', room: leaving.room, version: 2, snapshot: Y.encodeSnapshot(Y.snapshot(world.roomDoc())) })

    world.relay().unconfirmed(tab.id)
    await world.advance(LEAVING_MS)

    expect([world.of('left').length, world.of('refused').map(({ conn }) => conn), world.relay().holds(leaving.id)]).toEqual([1, [tab.id], false])
  })

  test.each([
    ['a save holding their typing is heard', true, []],
    ['no save is heard', false, ['tab']],
  ])('a typist the API could not confirm while a save as them is out, which is stored, has nothing taken out in their leaving grace, and once %s is let go with %j taken out', async (_, heard, takenOut) => {
    let land: (answer: Awaited<ReturnType<ApiFetch>>) => void = () => {}
    const fetch = vi.fn<ApiFetch>(() => new Promise(resolve => land = resolve))
    const world = await createRelayWorld({ fetch })
    const tab = await world.open({ cookie: 'session=alice' })
    await world.open({ cookie: 'session=bob' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    tab.type('stored ')
    await world.advance(0)
    const saving = world.relay().run(tab.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(0)

    world.relay().unconfirmed(tab.id)
    await world.advance(0)
    land({ status: 200, headers: {}, body: {} })
    await saving
    heard && await world.say({ type: 'saved', room: tab.room, version: 2, snapshot: Y.encodeSnapshot(Y.snapshot(world.roomDoc())) })
    const held = world.relay().holds(tab.id)
    await world.advance(LEAVING_MS - 1)
    const inGrace = world.of('refused').length
    await world.advance(1)

    expect([held, inGrace, world.of('refused').map(({ conn }) => conn === tab.id ? 'tab' : conn), world.relay().holds(tab.id), tab.closed]).toEqual([!heard, 0, takenOut, false, 'closed'])
  })

  test('a typist the API could not confirm while a save as them is out keeps their typing through a save heard before that one answers', async () => {
    let land: (answer: Awaited<ReturnType<ApiFetch>>) => void = () => {}
    const fetch = vi.fn<ApiFetch>(() => new Promise(resolve => land = resolve))
    const world = await createRelayWorld({ fetch })
    const tab = await world.open({ cookie: 'session=alice' })
    await world.open({ cookie: 'session=bob' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    const before = Y.encodeSnapshot(Y.snapshot(world.roomDoc()))
    tab.type('stored ')
    await world.advance(0)
    const saving = world.relay().run(tab.id, { kind: 'write', iri: LIVE, background: false, body: {} }, 1)
    await world.advance(0)

    world.relay().unconfirmed(tab.id)
    await world.say({ type: 'saved', room: tab.room, version: 2, snapshot: before })
    const meanwhile = world.of('refused').length
    land({ status: 200, headers: {}, body: {} })
    await saving
    await world.say({ type: 'saved', room: tab.room, version: 3, snapshot: Y.encodeSnapshot(Y.snapshot(world.roomDoc())) })

    expect([meanwhile, world.of('refused').length, world.relay().holds(tab.id)]).toEqual([0, 0, false])
  })

  test('a typist the API could not confirm while only a read as them is out has their typing sent to take out at once', async () => {
    const fetch = vi.fn<ApiFetch>(() => new Promise(() => {}))
    const world = await createRelayWorld({ fetch })
    const tab = await world.open({ cookie: 'session=alice' })
    await world.open({ cookie: 'session=bob' })
    await world.say({ type: 'owner', server: 'owner' }, 1)
    tab.type('unsure ')
    await world.advance(0)
    void world.relay().run(tab.id, { kind: 'read', iri: LIVE, background: true }, 1)
    await world.advance(0)

    world.relay().unconfirmed(tab.id)
    await world.advance(0)

    expect([fetch.mock.calls.length, world.of('refused').map(({ conn }) => conn === tab.id)]).toEqual([1, [true]])
  })

  test('a typist the API could not confirm is closed only once their unsaved typing is on its way to be taken out, so a leave as the session closes sends nothing of theirs', async () => {
    const world = await createRelayWorld({ leaves: 'on-close' })
    const alice = await world.open({ cookie: 'session=alice' })
    await world.open({ cookie: 'session=bob' })
    alice.type('unsure ')
    await world.advance(0)

    world.relay().unconfirmed(alice.id)
    await world.advance(0)

    expect([world.of('left'), world.of('refused').map(({ conn }) => conn), alice.closed]).toEqual([[], [alice.id], 'closed'])
  })
})

describe('a window\'s other messages', () => {
  test('a refresh goes to the owner naming the window\'s text', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()

    alice.send({ type: 'refresh' })
    await world.advance(0)

    expect([world.of('refresh').map(({ iri }) => iri), world.local.filter(({ type }) => type === 'refresh').length]).toEqual([[LIVE], 1])
  })

  test('a start goes to the owner as the window\'s person, and go and fail come back to that window only', async () => {
    const world = await createRelayWorld()
    const alice = await world.open({ cookie: 'session=alice' })
    const bob = await world.open()
    const op = { kind: 'restore' as const, iri: LIVE, targetIri: LIVE }

    alice.send({ type: 'start', opId: 'op-1', op })
    alice.send({ type: 'start', opId: 'op-2', op })
    await world.advance(0)
    await world.say({ type: 'go', opId: 'op-1' })
    await world.say({ type: 'go', opId: 'op-1' })
    await world.say({ type: 'fail', opId: 'op-2', reason: 'busy' })

    expect([world.of('start').map(({ opId, person }) => [opId, person]), alice.inbox.map(({ type }) => type), bob.inbox]).toEqual([[['op-1', personKey(SITE, 'session=alice')], ['op-2', personKey(SITE, 'session=alice')]], ['go', 'fail'], []])
  })

  test('a window without write access, or naming another text, is refused its start', async () => {
    const world = await createRelayWorld()
    const reader = await world.open({ canWrite: false })
    const writer = await world.open()

    reader.send({ type: 'start', opId: 'op-1', op: { kind: 'restore', iri: LIVE, targetIri: LIVE } })
    writer.send({ type: 'start', opId: 'op-2', op: { kind: 'keep', room: `${SITE}/_api/component/html_contents/2#html@0`, update: new Uint8Array(), seen: new Uint8Array() } })
    await world.advance(0)

    expect([reader.told('fail'), writer.told('fail'), world.of('start')]).toEqual([[{ type: 'fail', opId: 'op-1', reason: 'refused' }], [{ type: 'fail', opId: 'op-2', reason: 'refused' }], []])
  })

  test('a start not yet gone ahead is sent again to a new owner, and a starter leaving before go tells the owner it is done', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'start', opId: 'op-1', op: { kind: 'restore', iri: LIVE, targetIri: LIVE } })
    await world.advance(0)

    await world.say({ type: 'owner', server: 'b' }, 2)
    alice.close()
    await world.advance(0)

    expect([world.of('start').length, world.of('done').map(({ opId, ok }) => [opId, ok])]).toEqual([2, [['op-1', false]]])
  })

  test('a Keep mine whose unlock was heard is never sent again to a new owner, since it already ran', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: alice.room, update: Y.encodeStateAsUpdate(world.roomDoc()), seen: Y.encodeSnapshot(Y.emptySnapshot) } })
    await world.advance(0)

    await world.say({ type: 'unlock', opId: 'keep-1', room: alice.room, ops: 1, changed: true, sv: Y.encodeStateVector(world.roomDoc()), edit: Y.encodeStateAsUpdate(world.roomDoc()), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior: Y.encodeSnapshot(Y.emptySnapshot) }, 2)
    await world.say({ type: 'owner', server: 'b' }, 3)
    alice.close()
    await world.advance(0)

    expect([world.of('start').map(({ opId }) => opId), world.of('done')]).toEqual([['keep-1'], []])
  })
})

describe('a window\'s starts and their access checks', () => {
  const RESTORE = { kind: 'restore' as const, iri: LIVE, targetIri: LIVE }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  function hearing({ throwing = '' } = {}) {
    const checks: ReturnType<typeof deferred<boolean>>[] = []
    const heard: string[] = []
    const conn: Window = { id: 'conn-1', room: roomAt(), open: true, person: 'alice', user: '/_api/users/alice', iri: LIVE, canWrite: true }
    const ops = {
      start: (_conn: Window, opId: string) => {
        if (opId === throwing) {
          throw new Error('start failed')
        }
        heard.push(`start ${opId}`)
      },
      done: (_conn: Window, opId: string) => heard.push(`done ${opId}`),
      locked: (_conn: Window, opId: string) => heard.push(`locked ${opId}`),
    } as unknown as RelayOps
    const hear = (message: Messages['fromWindow']) => hearWindow({
      conn,
      ops,
      hellos: {} as ReturnType<typeof createHellos>,
      tell: (_conn, message) => heard.push(`${message.type} ${'opId' in message ? message.opId : ''}`),
      allowed: () => {
        const check = deferred<boolean>()
        checks.push(check)
        return check.promise
      },
      dropped: () => {},
      refresh: () => {},
    }, message)
    return { checks, heard, hear }
  }

  test('a done heard before its start\'s access check ends goes after the start', async () => {
    const { checks, heard, hear } = hearing()

    hear({ type: 'start', opId: 'op-1', op: RESTORE })
    hear({ type: 'done', opId: 'op-1', ok: false })
    await settle()
    const before = [...heard]
    checks[0]!.resolve(true)
    await settle()

    expect([before, heard]).toEqual([[], ['start op-1', 'done op-1']])
  })

  test('a second start from one connection waits for the first one\'s access check', async () => {
    const { checks, heard, hear } = hearing()

    hear({ type: 'start', opId: 'op-1', op: RESTORE })
    hear({ type: 'start', opId: 'op-2', op: RESTORE })
    await settle()
    const asked = checks.length
    checks[0]!.resolve(false)
    await settle()
    checks[1]!.resolve(true)
    await settle()

    expect([asked, heard]).toEqual([1, ['fail op-1', 'start op-2']])
  })

  test('a start whose handling throws holds back none of its connection\'s later starts', async () => {
    const { checks, heard, hear } = hearing({ throwing: 'op-1' })

    hear({ type: 'start', opId: 'op-1', op: RESTORE })
    hear({ type: 'start', opId: 'op-2', op: RESTORE })
    await settle()
    checks[0]!.resolve(true)
    await settle()
    checks[1]!.resolve(true)
    await settle()

    expect(heard).toEqual(['start op-2'])
  })

  test('a lock answer is never held behind a start\'s access check', () => {
    const { heard, hear } = hearing()

    hear({ type: 'start', opId: 'op-2', op: RESTORE })
    hear({ type: 'locked', opId: 'op-1', sv: new Uint8Array(), seen: new Uint8Array() })

    expect(heard).toEqual(['locked op-1'])
  })
})

describe('a join while the text is let go', () => {
  const later = (depth: number, run: () => void): unknown => depth ? Promise.resolve().then(() => later(depth - 1, run)) : run()

  async function heldFor(world: RelayWorld, window: RelayWindow) {
    await world.advance(0)
    const held = world.relay().holders(world.text).map(({ conn }) => conn)
    window.send({ type: 'hello' })
    await world.advance(0)
    await world.say({ type: 'hello', id: world.of('ask').at(-1)?.id ?? 'none', gen: 0, ops: 0, base: new Uint8Array([0, 0]), holds: Y.encodeSnapshot(Y.emptySnapshot) })
    return { held, told: window.told('hello').length }
  }

  test('a join whose text would be let go while it rechecks the lock keeps the text held and joins it (finding 3)', async () => {
    const seen: unknown[] = []
    const wanted: unknown[] = []
    for (let depth = 0; depth <= 12; depth++) {
      const world = await createRelayWorld()
      const alice = await world.open()
      const bob = await world.open({ joining: () => later(depth, () => alice.close()) })
      seen.push({ depth, ...await heldFor(world, bob) })
      wanted.push({ depth, held: [bob.id], told: 1 })
    }

    expect(seen).toEqual(wanted)
  })

  test('a text stays held until every join in progress on it has ended', async () => {
    const seen: unknown[] = []
    const wanted: unknown[] = []
    for (let depth = 0; depth <= 12; depth++) {
      const world = await createRelayWorld()
      const alice = await world.open()
      const bob = await world.open({
        joining: () => {
          void world.relay().join({ id: 'loader', text: world.text, iri: LIVE, room: roomAt(), cookie: 'loader', user: '/_api/users/loader', canWrite: true })
          world.relay().leave('loader')
          later(depth, () => alice.close())
        },
      })
      seen.push({ depth, ...await heldFor(world, bob) })
      wanted.push({ depth, held: [bob.id], told: 1 })
    }

    expect(seen).toEqual(wanted)
  })

  test('a join that ends without joining lets its text go once no window holds it', async () => {
    const world = await createRelayWorld()
    await world.open({ joining: window => window.close() })
    await world.advance(0)

    expect(await world.redis.client('listeners').publish(namesOf(world.text).op, '')).toBe(1)
  })
})

describe('a room the text moved down from', () => {
  test('a window joining it is told the gen the text moved to', async () => {
    const world = await createRelayWorld()
    await world.open({ gen: 2 })
    world.relay().moved(world.text, roomAt(5), 2)

    const late = await world.open({ gen: 5 })

    expect(late.told('lineage')).toEqual([{ type: 'lineage', gen: 2 }])
  })
})

describe('seed regressions', () => {
  test('seed 977: a Delete whose owner was outranked before its lock reached the relay still shows its window the unsaved words its edit removed, though the relay dropped that lock', async () => {
    const world = await createRelayWorld()
    const alice = await world.open({ doc: new Y.Doc({ gc: false }) })
    const own = ownChanges(alice.doc, () => false)
    alice.type('mine')
    await world.advance(0)
    await world.say({ type: 'owner', server: 'a' }, 5)
    const room = world.roomDoc()
    const prior = Y.encodeSnapshot(Y.snapshot(room))
    const from = Y.encodeStateVector(room)
    room.transact(() => room.getXmlFragment('default').delete(0, 1), REDIS)
    await world.advance(0)
    const removed = textIn(alice.doc)

    await world.say({ type: 'lock', opId: 'delete-1', room: alice.room, until: 60_000 }, 4)
    await world.say({ type: 'unlock', opId: 'delete-1', room: alice.room, ops: 2, changed: true, sv: Y.encodeStateVector(room), edit: Y.encodeStateAsUpdate(room, from), base: Y.encodeSnapshot(Y.emptySnapshot), takeOut: Y.encodeSnapshot(Y.emptySnapshot), prior }, 4)
    const shown: (string | undefined)[] = []
    const ports = { lockInput: vi.fn(), held: (words: Y.Doc) => ({ text: textIn(words), words, typed: false }), unlockInput: vi.fn(), clearUndo: vi.fn(), focused: () => false }
    const lock = windowLock({ doc: alice.doc, ports, send: alice.send, expired: vi.fn(), uncovered: vi.fn(), unlocked: vi.fn(), unheld: (unlock, copy) => shown.push(afterUnheld({ copy, own, changed: unlock.changed, edit: unlock.edit, base: unlock.base, prior: unlock.prior, ports })?.conflict.text) })
    alice.inbox.forEach(message => message.type === 'lock' ? lock.heard(message.opId) : message.type === 'unlock' && lock.unlock(message))

    expect([removed, alice.told('lock'), shown, ports.unlockInput.mock.calls]).toEqual(['', [], ['mine'], []])
  })
})

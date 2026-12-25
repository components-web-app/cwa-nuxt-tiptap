import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { encodeMessage } from '../../co-editing/protocol'
import { roomName } from '../../co-editing/room-name'
import { createRelayOps } from './relay-ops'
import type { OpConnection } from './relay-ops'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, DRAFT, heardOn, OP, publish, restore, runOp, startOp } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }

function relayOps() {
  const clock = createFakeClock(createFakeRedis())
  const told: [string, string, number?][] = []
  const sent: Record<string, any>[] = []
  const conns: OpConnection[] = []
  const ops = createRelayOps({
    server: 'b',
    live: LIVE,
    clock,
    conns: () => conns,
    send: message => sent.push(message),
    tell: (conn, message) => told.push([conn, message.type, 'epoch' in message ? message.epoch : undefined]),
    flush: async () => {},
    epochOfRow: async () => undefined,
  })
  return { clock, told, sent, conns, ops }
}

describe('lock, ack and reply', () => {
  test('a publish locks D and P; a delete of D locks D; others lock their target', async () => {
    const locked: string[][] = []
    for (const op of [publish(), deleteDraft(), restore(DRAFT), restore()]) {
      const { site, heard } = await ready(drafted)
      await runOp(site, 'a', op)
      locked.push(Object.keys(heard.of('lock')[0]?.rooms ?? {}).sort())
    }

    expect(locked).toEqual([[room(DRAFT, 0), room(LIVE, 0)].sort(), [room(DRAFT, 0)], [room(DRAFT, 0)], [room(LIVE, 0)]])
  })

  test('a lock goes on the op channel and to the owner\'s own connections', async () => {
    const { site, alice } = await ready()
    site.redis.messages.hold()
    await startOp(site, 'a', restore())
    const waiting = site.redis.messages.waiting.filter(({ channel, message }) => channel === OP && JSON.parse(message).type === 'lock')

    expect([alice.inbox.map(({ type }) => type), waiting.length > 0]).toEqual([['lock'], true])
  })

  test('the owner renews a lock every 5 s until its unlock', async () => {
    const { site, heard } = await ready()
    const request = await startOp(site, 'b', restore())
    await site.advance(12_000)
    const during = heard.of('lock').map(({ until }) => until)
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(12_000)

    expect([during.length, new Set(during).size, heard.of('lock').length]).toEqual([3, 3, 3])
  })

  test('a join during a lock is held until the unlock', async () => {
    const { site } = await ready()
    const request = await startOp(site, 'b', restore())
    await site.advance(2000)
    const bob = await site.open('b', 'bob')
    let joined = false
    bob.joined.then(() => joined = true)
    await site.advance(3000)
    const held = joined
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(1000)

    expect([held, joined, site.server('b').owning.relay.holds(bob.id)]).toEqual([false, true, true])
  })

  test('a window whose join is held, as its room was already synced to it, is told the lock at once and gets the unlock with everyone, so it holds its keys and never stays read-only', async () => {
    const { site } = await ready()
    const request = await startOp(site, 'b', restore())
    await site.advance(2000)
    const bob = await site.open('b', 'bob')
    await site.advance(500)
    const during = bob.inbox.map(({ type }) => type)
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(1000)

    expect([during, bob.inbox.filter(({ type }) => type === 'unlock').map(message => 'opId' in message && message.opId)]).toEqual([['lock'], ['op-1']])
  })

  test('a server whose last window on a locked text leaves still knows the lock, so a window joining it next is held and told the lock', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    const request = await startOp(site, 'a', restore())
    await site.advance(500)
    bob.close()
    await site.advance(100)
    const carol = await site.open('b', 'carol')
    await site.advance(500)
    const during = carol.inbox.map(({ type }) => type)
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(1000)

    expect([during, carol.inbox.filter(({ type }) => type === 'unlock').map(message => 'opId' in message && message.opId)]).toEqual([['lock'], ['op-1']])
  })

  test('a window that closes while its join is held is never connected, and its cookie is never used', async () => {
    const { site } = await ready()
    const request = await startOp(site, 'b', restore())
    await site.advance(2000)
    const bob = await site.open('b', 'bob')
    await site.advance(1000)
    bob.close()
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(1000)
    site.api.conflicts++
    await site.advance(10_000)

    expect([site.server('b').owning.relay.holds(bob.id), site.calls.filter(({ request }) => request.headers.cookie === 'bob').length]).toEqual([false, 0])
  })

  test('a window that closes at any moment of its held join, even while its relay enters the text again, is never connected', async () => {
    const connected: number[] = []
    for (let waits = 0; waits < 300; waits += 3) {
      const { site } = await ready()
      const carl = answersLocks(await site.open('b', 'carl'))
      await site.advance(1000)
      const request = await startOp(site, 'a', restore())
      await site.advance(2000)
      const bob = await site.open('b', 'bob')
      carl.close()
      for (let at = 0; at < waits; at++) {
        await Promise.resolve()
      }
      bob.close()
      request.send({ type: 'done', opId: 'op-1', ok: false })
      await site.advance(5000)
      site.server('b').owning.relay.holds(bob.id) && connected.push(waits)
    }

    expect(connected).toEqual([])
  })

  test('a relay takes a lock naming a newer epoch as an unlock of the old room', async () => {
    const { ops, told, conns } = relayOps()
    conns.push({ id: 'w', room: room(LIVE, 1), open: true, person: 'p', doc: new Y.Doc() })
    ops.heard({ type: 'lock', term: 1, opId: 'one', rooms: { [room(LIVE, 1)]: new Uint8Array([0]) }, until: 20_000 })
    let freed: number | undefined | 'waiting' = 'waiting'
    ops.hold(room(LIVE, 1)).then(next => freed = next && 'epoch' in next ? next.epoch : undefined)
    ops.heard({ type: 'lock', term: 1, opId: 'two', rooms: { [room(LIVE, 2)]: new Uint8Array([0]) }, until: 25_000 })
    await new Promise(resolve => setImmediate(resolve))

    expect([freed, ops.locking(room(LIVE, 1)), told]).toEqual([2, false, [['w', 'lock', undefined], ['w', 'moved', 2]]])
  })

  test('a relay ignores any op message carrying a lower term than it has seen', async () => {
    const { site, alice } = await ready()
    const bob = await site.open('b', 'bob')
    await site.redis.client('test').publish(OP, encodeMessage('op', { type: 'owner', term: 5, server: 'x' }))
    await site.settle()
    await site.redis.client('test').publish(OP, encodeMessage('op', { type: 'lock', term: 4, opId: 'old', rooms: { [bob.room]: new Uint8Array([0]) }, until: 1 }))
    await site.settle()

    expect([bob.inbox, alice.inbox]).toEqual([[], []])
  })

  test('a relay acks at once, naming its connections on the locked rooms', async () => {
    const { site, heard } = await ready(drafted)
    const bob = await site.open('b', 'bob')
    await site.open('b', 'dora', { iri: DRAFT })
    await site.request('b', 'admin-2')
    await startOp(site, 'a', restore())

    expect(heard.of('ack').map(({ server, conns }) => [server, conns])).toEqual([['a', [expect.stringMatching(/^a-window/)]], ['b', [bob.id]]])
  })

  test('a relay replies for each window as its `locked` arrives, with the update since `sv`', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    bob.type('before')
    await site.advance(3000)
    const request = await startOp(site, 'a', restore())
    const sv = heard.of('lock')[0]!.rooms[bob.room]!
    const replied = heard.of('reply').map(({ conn }) => conn)
    bob.send({ type: 'locked', opId: request.opId })
    await site.settle()
    const reply = heard.of('reply').find(({ conn }) => conn === bob.id)!
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(site.server('b').rooms.doc(bob.room), sv))

    expect([replied.includes(bob.id), reply.room, Y.encodeStateVector(doc).length > 0, Buffer.from(reply.update).equals(Buffer.from(Y.encodeStateAsUpdate(site.server('b').rooms.doc(bob.room), sv)))]).toEqual([false, bob.room, true, true])
  })

  test('no server ever sets `connection.readOnly`', () => {
    const server = join(__dirname, '..')
    const files = ['owning', 'operations', 'saving'].flatMap(folder => readdirSync(join(server, folder)).filter(name => name.endsWith('.ts') && !name.endsWith('.spec.ts')).map(name => readFileSync(join(server, folder, name), 'utf8')))

    expect(files.filter(source => source.includes('readOnly'))).toEqual([])
  })

  test('a window back online during a lock has its offline typing in its reply', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    bob.offline()
    bob.type('offline')
    const request = await startOp(site, 'a', restore())
    await site.advance(500)
    bob.online()
    bob.send({ type: 'locked', opId: request.opId })
    await site.settle()
    const reply = heard.of('reply').find(({ conn }) => conn === bob.id)!
    const doc = new Y.Doc()
    Y.applyUpdate(doc, site.storedState()!.y)
    Y.applyUpdate(doc, reply.update)

    expect(site.texts.toHtml(doc)).toBe('<p>Start offline</p>')
  })

  test('a relay passes a lock only to its own connections on that room, once', async () => {
    const { site, alice } = await ready(drafted)
    const bob = await site.open('b', 'bob')
    const dora = await site.open('b', 'dora', { iri: DRAFT })
    await startOp(site, 'b', restore())

    expect([alice.inbox.map(({ type }) => type), bob.inbox.map(({ type }) => type), dora.inbox]).toEqual([['lock'], ['lock'], []])
  })

  test('an unreadable lock, ack, reply, cut, unlock or done is ignored', async () => {
    const { site, alice, heard } = await ready()
    const bob = await site.open('b', 'bob')
    const client = site.redis.client('test')
    for (const type of ['lock', 'ack', 'reply', 'cut', 'unlock', 'done', 'start']) {
      await client.publish(OP, JSON.stringify({ type, term: 9, opId: 'x', rooms: 'nope', conns: 3 }))
      await client.publish(OP, '{not json')
    }
    await site.advance(3000)
    bob.type('still')
    await site.advance(3000)

    expect([alice.inbox, bob.inbox, heard.of('ack'), site.stored()]).toEqual([[], [], [], '<p>Start still</p>'])
  })
})

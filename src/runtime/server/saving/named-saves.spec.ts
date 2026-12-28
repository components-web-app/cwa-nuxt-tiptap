import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeMessage } from '../../co-editing/protocol'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, passing, publish, restore, runOp } from '../../../../test/utils/owner-ops'
import { userOf } from '../../../../test/utils/fake-cwa-api'
import type { HeldMessage } from '../../../../test/utils/fake-redis'

const OP = `${SITE}:op:${LIVE}#html`
const isCredit = ({ channel, message }: HeldMessage) => channel === OP && decodeMessage('op', message)?.type === 'typed'

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const logs: { server: string, event: string, fields?: Record<string, unknown> }[] = []
  const site = await createOwnerSite({ ...options, hooks: server => ({ log: (event, fields) => logs.push({ server, event, fields }) }) })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  const bob = answersLocks(await site.open('b', 'bob'))
  await site.advance(1000)
  return { site, alice, bob, logs }
}

const named = (site: OwnerSite, from = 0) => site.api.signed.slice(from).map(({ sub, contributors }) => [sub, contributors])
const unattributed = (logs: { event: string }[]) => logs.filter(({ event }) => event === 'unattributed').length

describe('whom a save names as having changed the text', () => {
  test('typing on the owner\'s own server is named in its save with no wait, though Redis carries nothing', async () => {
    const { site, alice, logs } = await ready()
    site.redis.messages.hold()
    alice.type('alice')
    await site.advance(600)

    expect([named(site), unattributed(logs)]).toEqual([[[userOf('alice'), [userOf('alice')]]], 0])
  })

  test('typing on another server is named in the save that holds it, even when its credit reaches the owner after the typing', async () => {
    const { site, bob, logs } = await ready()
    site.redis.messages.hold()
    bob.type('bob')
    await passing(site, 600, isCredit)
    const before = site.api.signed.length
    site.redis.messages.release()
    await site.advance(1000)

    expect([before, named(site).map(([, people]) => people), unattributed(logs)]).toEqual([0, [[userOf('bob')]], 0])
  })

  test('typing whose credit never comes is saved after a short wait naming only who is known, and logged once as counts', async () => {
    const { site, alice, bob, logs } = await ready()
    site.redis.messages.hold()
    alice.type('alice')
    bob.type('bob')
    await passing(site, 3000, isCredit)

    expect([named(site), logs.filter(({ event }) => event === 'unattributed').map(({ fields }) => Object.keys(fields!).sort())]).toEqual([[[userOf('alice'), [userOf('alice')]]], [['named', 'unexplained']]])
  })

  test('each person typing on two servers is named once, in sorted order, and nobody is named again in a save that holds none of their words', async () => {
    const { site, alice, bob, logs } = await ready()
    bob.type('bob')
    alice.type('alice')
    await site.advance(3000)
    alice.type('again')
    await site.advance(3000)

    expect([named(site).map(([, people]) => people), unattributed(logs)]).toEqual([[[userOf('alice'), userOf('bob')].sort(), [userOf('alice')]], 0])
  })

  test('someone taking out saved words is named, and so is each of two people on two servers who first took out the same saved word there', async () => {
    const { site, alice, bob, logs } = await ready({ live: { html: '<p>alpha beta</p>', version: 1 } })
    site.redis.messages.hold()
    alice.erase(4)
    bob.erase(4)
    site.redis.messages.release()
    await site.advance(3000)

    expect([site.stored(), named(site).map(([, people]) => people), unattributed(logs)]).toEqual(['<p>alpha </p>', [[userOf('alice'), userOf('bob')].sort()], 0])
  })

  test('a leaver on another server is named in the save made as them', async () => {
    const { site, bob } = await ready()
    bob.type('bob')
    await site.settle()
    bob.close()
    await site.advance(3000)

    expect(named(site)).toEqual([[userOf('bob'), [userOf('bob')]]])
  })

  test('a new owner names the typing it saves, from credits sent again after the handoff, and nobody the old owner already saved', async () => {
    const { site, alice, bob, logs } = await ready()
    alice.type('alice')
    await site.advance(3000)
    bob.type('bob')
    await site.settle()
    await site.owner('a')!.release()
    await site.advance(10_000)

    expect([site.owners(), named(site).map(([, people]) => people), site.stored()?.includes('bob'), unattributed(logs)]).toEqual([['b'], [[userOf('alice')], [userOf('bob')]], true, 0])
  })

  test('a save made after a failed one names the same people, and anyone who typed since', async () => {
    const { site, alice, bob } = await ready()
    site.fault(call => call.request.method === 'PATCH' && !call.url.includes('/_/collaboration_states'), 503)
    alice.type('alice')
    await site.advance(1000)
    const failed = site.writes().filter(call => call.response?.status === 503).length
    bob.type('bob')
    await site.advance(5000)

    expect([failed, named(site).map(([, people]) => people)]).toEqual([1, [[userOf('alice'), userOf('bob')].sort()]])
  })

  test('an op\'s cut save names everyone whose typing it holds, with no wait, and Publish, Restore and their edits carry no header', async () => {
    const { site, alice, bob, logs } = await ready()
    alice.type('alice')
    bob.type('bob')
    await site.settle()
    await runOp(site, 'a', publish())
    const cut = named(site)
    const from = site.writes().length
    await runOp(site, 'a', restore())
    await site.advance(3000)

    expect([cut.map(([, people]) => people), site.writes().slice(from).some(({ request }) => 'x-cwa-contributors' in request.headers), unattributed(logs)]).toEqual([[[userOf('alice'), userOf('bob')].sort()], false, 0])
  })

  test('Keep mine\'s save names only the person who chose it, and goes as them', async () => {
    const { site, alice, bob } = await ready()
    alice.type('alice')
    await site.advance(3000)
    const room = site.owner('a')!.room()!
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room.doc))
    copy.transact(() => site.texts.replace(copy, '<p>Kept by Bob</p>'))
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: bob.room, update: Y.encodeStateAsUpdate(copy), seen: Y.encodeSnapshot(Y.snapshot(room.doc)) } })
    await site.advance(5000)

    expect([site.stored(), named(site).slice(-1)]).toEqual(['<p>Kept by Bob</p>', [[userOf('bob'), [userOf('bob')]]]])
  })

  test('a refusal\'s save names the others whose typing it holds, never the refused person, and carries no header when nobody else typed', async () => {
    const { site, alice, bob } = await ready()
    bob.type('bad')
    await site.settle()
    bob.refuse()
    await site.advance(5000)
    const alone = site.writes().filter(({ request }) => 'x-cwa-contributors' in request.headers).length
    const carol = answersLocks(await site.open('b', 'carol'))
    await site.advance(1000)
    carol.type('carol')
    alice.type('alice')
    await site.settle()
    const dave = answersLocks(await site.open('b', 'dave'))
    dave.type('dave')
    await site.settle()
    dave.refuse()
    await site.advance(5000)

    expect([alone, site.stored()?.includes('bad'), site.stored()?.includes('dave'), named(site).flatMap(([, people]) => people)]).toEqual([0, false, false, [userOf('alice'), userOf('carol')].sort()])
  })

  test('a refused person\'s take-out leaves erased what someone else still connected erased too, while bringing back what only they erased', async () => {
    const { site, alice, bob, logs } = await ready({ live: { html: '<p>alpha beta gamma</p>', version: 1 } })
    site.redis.messages.hold()
    alice.erase(6)
    bob.erase(11)
    site.redis.messages.release()
    await site.advance(100)
    bob.refuse()
    await site.advance(5000)

    expect([site.stored(), site.projected(), alice.text(), unattributed(logs)]).toEqual(['<p>alpha beta</p>', '<p>alpha beta</p>', 'alpha beta', 0])
  })

  test('a refused person\'s take-out never brings back what a landed save holds erased, though their server hadn\'t heard of that save', async () => {
    const { site, alice, bob, logs } = await ready({ live: { html: '<p>alpha beta gamma</p>', version: 1 } })
    site.redis.messages.hold()
    alice.erase(6)
    bob.erase(6)
    const savedToB = ({ channel, message, to }: HeldMessage) => channel === OP && to.startsWith('b:') && decodeMessage('op', message)?.type === 'saved'
    await passing(site, 3000, savedToB)
    const stored = site.stored()
    bob.refuse()
    await passing(site, 5000, savedToB)

    expect([stored, site.stored(), site.projected(), unattributed(logs)]).toEqual(['<p>alpha beta</p>', '<p>alpha beta</p>', '<p>alpha beta</p>', 0])
  })

  test('someone whose save the API refuses for lost access is named for nothing more, though a save holds their typing', async () => {
    const { site, alice, bob } = await ready()
    bob.type('bob')
    await site.settle()
    site.api.refuse.bob = { writes: 403 }
    site.redis.messages.hold()
    await passing(site, 3000, ({ channel, message }) => channel === OP && decodeMessage('op', message)?.type === 'refused')
    alice.type('alice')
    await passing(site, 3000, ({ channel, message }) => channel === OP && decodeMessage('op', message)?.type === 'refused')

    expect([site.stored()?.includes('bob'), named(site).flatMap(([, people]) => people)]).toEqual([true, [userOf('alice')]])
  })

  test('the header and the people it names are never in a log line', async () => {
    const { site, alice, bob, logs } = await ready()
    site.redis.messages.hold()
    alice.type('alice')
    bob.type('bob')
    await passing(site, 3000, isCredit)
    site.redis.messages.release()
    alice.type('again')
    await site.advance(3000)
    const lines = JSON.stringify(logs)

    expect([site.api.signed.length > 0, lines.includes('/_/users/'), site.writes().some(({ request }) => lines.includes(request.headers['x-cwa-contributors'] ?? '\u0000'))]).toEqual([true, false, false])
  })

  test('a site with no key names nobody and sends no header', async () => {
    const { site, alice } = await ready({ unsigned: true })
    alice.type('alice')
    await site.advance(3000)

    expect([site.stored()?.includes('alice'), site.writes().some(({ request }) => 'x-cwa-contributors' in request.headers)]).toEqual([true, false])
  })
})

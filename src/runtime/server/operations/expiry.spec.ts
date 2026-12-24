import { describe, expect, test } from 'vitest'
import { decodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, DRAFT, OP, publish, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite({ servers: ['a', 'b', 'c'], ...options })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice }
}

const rowReads = (site: OwnerSite, from: number) => site.calls.slice(from).filter(({ url, request }) => url.endsWith('/_/collaboration_states') && request.method === 'GET')
const restoreTo = (site: OwnerSite, html: string) => () => {
  site.api.live = { html, version: site.api.live.version + 1 }
}

describe('expiry and owner crash', () => {
  test('a relay\'s lock with no renewal for 20 s releases its held joins and re-reads the row, so no held join waits for ever', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    const request = await startOp(site, 'c', restore())
    await untilGo(site, request)
    await site.crash('a')
    const late = await site.open('b', 'late')
    let joined = false
    late.joined.then(() => joined = true)
    const from = site.calls.length
    await site.advance(19_000)
    const held = joined
    await site.advance(2000)

    expect([held, joined, site.server('b').owning.relay.holds(late.id), rowReads(site, from).some(({ server, request: sent }) => server === 'b' && [bob.cookie, late.cookie].includes(sent.headers.cookie!))]).toEqual([false, true, true, true])
  })

  test('a relay that missed the unlock re-reads the row when its lock expires, and moves its windows', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    const request = await startOp(site, 'c', restore())
    await untilGo(site, request)
    site.redis.messages.hold()
    restoreTo(site, '<p>Earlier</p>')()
    request.send({ type: 'done', opId: request.opId, ok: true })
    const toB = ({ channel, to }: { channel: string, to: string }) => channel === OP && to === 'b:subscriber'
    for (let at = 0; at < 22_000; at += 500) {
      site.redis.messages.drop(toB)
      site.redis.messages.deliver()
      await site.advance(500)
    }

    expect(bob.inbox.filter(({ type }) => type !== 'lock')).toEqual([{ type: 'moved', epoch: 1 }])
  })

  test('an expired window asks its relay to resync, which reads the row with that window\'s cookie', async () => {
    const { site } = await ready()
    await site.open('b', 'carol')
    const bob = await site.open('b', 'bob')
    const from = site.calls.length
    bob.send({ type: 'resync', room: bob.room })
    await site.advance(100)

    expect(rowReads(site, from).map(({ server, request }) => [server, request.headers.cookie])).toEqual([['b', 'bob']])
  })

  test('a resync that finds a new epoch follows `moved`; otherwise nothing is told', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    bob.send({ type: 'resync', room: bob.room })
    await site.advance(100)
    const same = [...bob.inbox]
    await runOp(site, 'c', restore(), restoreTo(site, '<p>Earlier</p>'))
    bob.inbox.length = 0
    bob.send({ type: 'resync', room: bob.room })
    await site.advance(100)

    expect([same, bob.inbox]).toEqual([[], [{ type: 'moved', epoch: 1 }]])
  })

  test('a crashed owner\'s lease is taken by another server within 15 s', async () => {
    const { site } = await ready()
    await site.open('b', 'bob')
    await site.crash('a')
    let at = 0
    for (; at < 30_000 && !site.owners().length; at += 500) {
      await site.advance(500)
    }

    expect([at <= 15_000, site.owners()]).toEqual([true, ['b']])
  })

  test('a publish landing during an owner crash is applied by the next owner\'s load rule, and D\'s windows move to P', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'], ...drafted })
    answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    dora.type('drafted')
    await site.advance(3000)
    const request = await startOp(site, 'c', publish())
    await untilGo(site, request)
    await site.crash('a')
    site.api.publish()
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(40_000)

    expect([site.owners(), site.stored(), site.projected(), decodeStateBlob(site.api.state?.state)?.epoch, dora.inbox.some(message => message.type === 'moved' && message.name === LIVE)]).toEqual([[expect.stringMatching(/^[bc]$/)], '<p>Draft drafted</p>', '<p>Draft drafted</p>', 1, true])
  })

  test('an owner crash mid-op leaves the right text, and every window free', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    bob.type('saved')
    const request = await startOp(site, 'c', restore())
    await untilGo(site, request)
    await site.crash('a')
    await site.advance(25_000)
    bob.type('after')
    await site.advance(5000)

    expect([site.server('b').owning.relay.holds(bob.id), site.server('b').owning.relay.holds(bob.id) && !site.owner('b')?.versions().some(version => version.held), site.stored()]).toEqual([true, true, '<p>Start saved after</p>'])
  })

  test('a crash at any point of a save leaves HTML and state from one write', async () => {
    for (const delay of [0, 500, 1500]) {
      const { site, alice } = await ready()
      const bob = await site.open('b', 'bob')
      site.fault(({ server, request }) => server === 'a' && request.method === 'PATCH', { delay: 1000 })
      alice.type('word')
      await site.advance(500 + delay)
      await site.crash('a')
      await site.advance(30_000)
      bob.type('more')
      await site.advance(5000)

      expect(site.projected()).toBe(site.stored())
    }
  })
})

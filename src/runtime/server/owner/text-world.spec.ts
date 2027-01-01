import { describe, expect, test } from 'vitest'
import { createOwnerSite, LIVE, rowFor, SITE } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, publish, runOp } from '../../../../test/utils/owner-ops'
import { roomName } from '../../co-editing/room-name'
import { COMPACT_BYTES } from './compaction'

const DRAFT = `${LIVE}-draft-1`
const roomAt = (gen: number) => roomName({ site: SITE, iri: LIVE, field: 'html', gen })

describe('a text through its owner', () => {
  test('2: the first save into a published text makes the draft, with no lock and no notice for anyone', async () => {
    const site = await createOwnerSite({ publishable: true })
    const heard = heardOn(site)
    const alice = answersLocks(await site.open('a', 'alice'))
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    alice.type('first')
    await site.advance(3000)

    expect([site.api.draft?.html, site.api.live.html, heard.of('lock').length, [...alice.inbox, ...bob.inbox].filter(({ type }) => type === 'unlock' || type === 'lock')]).toEqual(['<p>Start first</p>', '<p>Start</p>', 0, []])
  })

  test('41: a row whose hash is not its component\'s stored HTML runs an outside op on load, putting the stored HTML in', async () => {
    const site = await createOwnerSite({ state: { ...rowFor(['Stale']), forVersion: 1 } })
    const heard = heardOn(site)
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(5000)
    const unlock = alice.inbox.find(({ type }) => type === 'unlock') as { notice?: string } | undefined

    expect([heard.of('lock').length, unlock?.notice, alice.html(), site.stored()]).toEqual([1, 'Changed outside the editor', '<p>Start</p>', '<p>Start</p>'])
  })

  test('42: a row of another lineage than the other version\'s starts a generation above both, and a window on an older one is told to rejoin it', async () => {
    const site = await createOwnerSite({ publishable: true, draft: { iri: DRAFT, html: '<p>Start</p>', version: 1 }, state: { ...rowFor(['Start'], { gen: 2, lineage: 'l-live' }), forVersion: 1 } })
    site.api.draftState = { ...rowFor(['Start'], { gen: 1, lineage: 'l-draft' }), forVersion: 1 }
    const alice = await site.open('a', 'alice')
    await site.advance(2000)
    const bob = await site.open('b', 'bob', { iri: DRAFT })
    await site.advance(6000)

    expect([site.owner('a')?.room()?.name, alice.inbox.filter(({ type }) => type === 'lineage'), alice.closed, bob.room, bob.closed, bob.html()]).toEqual([roomAt(3), [{ type: 'lineage', gen: 3 }], 'lineage', roomAt(3), undefined, '<p>Start</p>'])
  })

  test('46: a history over 1 MB is never compacted while anyone is on the text, and is compacted into the next generation when the text is next loaded, which saves on from there', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    for (let at = 0; at < 6; at++) {
      alice.type('x'.repeat(COMPACT_BYTES / 4))
      await site.advance(100)
      alice.erase(COMPACT_BYTES / 4 + 1)
      await site.advance(3000)
    }
    const whileOn = [site.storedState()?.gen, site.storedState()!.y.length > COMPACT_BYTES]
    alice.close()
    await site.advance(30_000)
    const released = site.owners()
    const bob = await site.open('b', 'bob')
    await site.advance(1500)
    const closedAtOnce = bob.closed
    await site.advance(4500)
    const compacted = [site.storedState()?.gen, site.storedState()!.y.length < 1000]
    const again = await site.open('b', 'bob', { gen: 1 })
    await site.advance(2000)
    const heard = heardOn(site)
    const from = site.calls.length
    again.type('after')
    await site.advance(3000)

    expect([whileOn, released, compacted, site.owner('b')?.room()?.name, closedAtOnce, again.room, heard.of('lock').length, site.calls.slice(from).filter(({ response }) => response?.status === 412).length, site.stored(), site.storedState()?.gen]).toEqual([[0, true], [], [1, true], roomAt(1), 'lineage', roomAt(1), 0, 0, '<p>Start after</p>', 1])
  })

  test('a history over 1 MB compacted on load keeps the ops\' records its row held', async () => {
    const ran = [{ ops: 2, saved: new Uint8Array([0]), removed: new Uint8Array([0, 0]) }]
    const words = 'x'.repeat(COMPACT_BYTES + 1)
    const site = await createOwnerSite({ live: { html: `<p>${words}</p>`, version: 1 }, state: rowFor([words], { term: 4, ops: 2, ran }) })
    await site.redis.client('test').set(`${SITE}:compact:${LIVE}#html`, 'compact')
    await site.open('a', 'alice')
    await site.advance(6000)

    expect([site.storedState()?.gen, site.storedState()?.ran]).toEqual([1, ran])
  })

  test('46: a takeover of a text over 1 MB while people are on it never compacts, so nobody is sent to rejoin', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    const bob = await site.open('b', 'bob')
    await site.advance(1000)
    for (let at = 0; at < 6; at++) {
      alice.type('x'.repeat(COMPACT_BYTES / 4))
      await site.advance(100)
      alice.erase(COMPACT_BYTES / 4 + 1)
      await site.advance(3000)
    }
    await site.crash('a')
    await site.advance(30_000)
    bob.type('after')
    await site.advance(3000)

    expect([site.owners(), site.storedState()?.gen, bob.closed, site.stored()]).toEqual([['b'], 0, undefined, '<p>Start after</p>'])
  })

  async function drafted() {
    const site = await createOwnerSite({ publishable: true })
    const alice = answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    return site
  }

  test('a failed publish puts the live version\'s row back byte for byte, signed as it was', async () => {
    const site = await drafted()
    const { state, htmlHash, forVersion } = site.api.stateOf(LIVE)!
    await runOp(site, 'a', publish(), () => {}, { ok: false })

    expect([site.api.draft?.html, site.api.stateOf(LIVE)]).toMatchObject(['<p>Start drafted</p>', { state, htmlHash, forVersion }])
  })

  test('a failed publish whose live version\'s row can\'t be put back writes the live HTML on a gen above the one Redis remembers, under a lineage of its own', async () => {
    const site = await drafted()
    site.api.live = { html: '<p>Live moved</p>', version: site.api.live.version + 1 }
    await site.redis.client('test:gen').set(`${SITE}:gen:${LIVE}#html`, '3')
    await runOp(site, 'a', publish(), () => {}, { ok: false })
    const room = site.owner('a')!.room()!

    expect([site.projected(), site.storedState()?.gen, site.storedState()?.lineage === room.lineage, room.gen]).toEqual(['<p>Live moved</p>', 4, false, 0])
  })

  test('a failed publish of a live version that had no row, once Redis has lost the gen it remembers, writes the live HTML on a gen above the room\'s', async () => {
    const site = await createOwnerSite({ publishable: true, draft: { iri: DRAFT, html: '<p>Start drafted</p>', version: 1 } })
    answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    await site.redis.client('test:gen').del(`${SITE}:gen:${LIVE}#html`)
    await runOp(site, 'a', publish(), () => {}, { ok: false })
    const room = site.owner('a')!.room()!

    expect([site.projected(), site.storedState()?.gen, site.storedState()?.lineage === room.lineage, room.gen]).toEqual(['<p>Start</p>', 1, false, 0])
  })
})

import { describe, expect, test } from 'vitest'
import { createOwnerSite, LIVE, rowFor, SITE } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn } from '../../../../test/utils/owner-ops'
import { roomName } from '../../co-editing/room-name'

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
})

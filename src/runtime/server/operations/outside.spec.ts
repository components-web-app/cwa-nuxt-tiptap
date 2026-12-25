import { describe, expect, test } from 'vitest'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, DRAFT, heardOn, restore, startOp, untilGo } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })
const drafted = () => ({ publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } })
const entry = (username: string | null, agent?: string) => ({ user: username === null ? null : { username }, agent: agent ? { name: agent } : null })

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

function writeOutside(site: OwnerSite, html: string) {
  site.api.live = { html, version: site.api.live.version + 1 }
}

const hint = (window: Window) => window.send({ type: 'refresh' })
const unlockOf = (window: Window) => window.inbox.find(({ type }) => type === 'unlock') as Extract<Window['inbox'][number], { type: 'unlock' }> | undefined
const lockingIn = (window: Window) => window.inbox.map(({ type }) => type).filter(type => type === 'lock' || type === 'unlock')
const roomHtml = (site: OwnerSite, server: string, name: string) => site.texts.toHtml(site.server(server).rooms.doc(name))

describe('the outside op', () => {
  test('an outside op locks, cuts with no save, seeds from the latest HTML, unlocks and notifies', async () => {
    const { site, alice, heard } = await ready()
    alice.type('saved')
    await site.advance(3000)
    const marks: Record<string, number> = {}
    alice.heard = (message) => {
      marks[message.type] = site.writes().length
      message.type === 'lock' && alice.send({ type: 'locked', opId: message.opId })
    }
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    await site.advance(5000)
    const between = site.writes().slice(marks.lock, marks.unlock).map(({ request }) => Object.keys(request.body as object).sort())

    expect([heard.of('lock').length, between, site.projected(), site.storedState()?.epoch, unlockOf(alice)?.notice]).toEqual([1, [['forVersion', 'htmlHash', 'state']], '<p>Outside</p>', 1, 'Changed outside the editor'])
  })

  test('an outside write\'s HTML is in the text once applied (I10)', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    writeOutside(site, '<p>Outside</p>')
    hint(bob)
    await site.advance(5000)
    const applied = [roomHtml(site, 'a', room(LIVE, 1)), roomHtml(site, 'b', room(LIVE, 1))]
    const later = answersLocks(await site.open('b', 'later'))
    await site.advance(500)
    later.type('more')
    await site.advance(3000)

    expect([applied, site.stored()]).toEqual([['<p>Outside</p>', '<p>Outside</p>'], '<p>Outside more</p>'])
  })

  test('unsaved typing in the cut is shown to its window, never dropped', async () => {
    const { site, alice } = await ready()
    const own = ownChanges(alice.doc, () => false)
    alice.type('unsaved')
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    await site.advance(5000)
    const unlock = unlockOf(alice)!

    expect([site.stored(), site.writes().some(({ request }) => JSON.stringify(request.body).includes('unsaved')), own.pastBase(unlock.base, unlock.prior)]).toEqual(['<p>Outside</p>', false, true])
  })

  test('restoring text the room saved earlier counts as outside', async () => {
    const { site, alice, heard } = await ready()
    alice.type('one')
    await site.advance(3000)
    const earlier = site.stored()
    alice.type('two')
    await site.advance(3000)
    writeOutside(site, earlier!)
    hint(alice)
    await site.advance(5000)

    expect([earlier, heard.of('lock').length, site.stored(), site.projected(), site.storedState()?.epoch]).toEqual(['<p>Start one</p>', 1, '<p>Start one</p>', '<p>Start one</p>', 1])
  })

  test('two outside triggers for one component version run as one op', async () => {
    const { site, alice, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    writeOutside(site, '<p>Outside</p>')
    alice.type('typed')
    hint(bob)
    await site.advance(1000)
    hint(alice)
    await site.advance(5000)
    hint(bob)
    await site.advance(5000)

    expect([heard.of('lock').length, heard.of('unlock').length, site.storedState()?.epoch, site.stored()]).toEqual([1, 1, 1, '<p>Outside</p>'])
  })

  test('a refresh hint for a version not ours starts one outside op, ours none', async () => {
    const { site, alice, heard } = await ready()
    alice.type('ours')
    await site.advance(3000)
    const writes = site.writes().length
    hint(alice)
    await site.advance(5000)
    const afterOurs = [heard.of('lock').length, site.writes().length - writes]
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    await site.advance(5000)

    expect([afterOurs, heard.of('lock').length, site.stored()]).toEqual([[0, 0], 1, '<p>Outside</p>'])
  })

  test('a refresh hint that finds no window open to read with is read again once one opens, and applied', async () => {
    const { site, alice } = await ready()
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    alice.close()
    await site.settle()
    const bob = await site.open('a', 'bob', { prepare: answersLocks })
    await site.advance(5000)

    expect([site.storedState()?.epoch, unlockOf(bob)?.notice, roomHtml(site, 'a', room(LIVE, 1))]).toEqual([1, 'Changed outside the editor', '<p>Outside</p>'])
  })

  test('refresh hints for one text arriving together are taken as one', async () => {
    const { site, alice, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    const reads = site.calls.length
    writeOutside(site, '<p>Outside</p>')
    for (let count = 0; count < 5; count++) {
      hint(alice)
      hint(bob)
    }
    await site.advance(5000)
    const componentReads = site.calls.slice(reads).filter(({ request, url }) => request.method === 'GET' && url.includes('/component/'))

    expect([heard.of('lock').length, site.storedState()?.epoch, componentReads.length]).toEqual([1, 1, 3])
  })

  test('outside writes during another op fold into its seed, losing none', async () => {
    const { site, alice, heard } = await ready()
    alice.type('cut')
    const request = await startOp(site, 'b', restore())
    writeOutside(site, '<p>Start cut</p><p>First</p>')
    await untilGo(site, request)
    writeOutside(site, `${site.stored()}<p>Second</p>`)
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(5000)

    expect([heard.of('lock').length, site.stored(), site.projected(), site.storedState()?.epoch]).toEqual([1, '<p>Start cut</p><p>First</p><p>Second</p>', '<p>Start cut</p><p>First</p><p>Second</p>', 1])
  })

  test('an outside removal then an outside publish: the removed word is nowhere (I7)', async () => {
    const site = await createOwnerSite(drafted())
    const pat = answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    dora.type('gone')
    await site.advance(3000)
    const typed = site.api.draft!.html
    site.api.draft = { ...site.api.draft!, html: '<p>Draft</p>', version: site.api.draft!.version + 1 }
    hint(dora)
    await site.advance(5000)
    site.api.publish()
    hint(pat)
    await site.advance(5000)
    const everywhere = [site.stored(), site.projected(), roomHtml(site, 'a', room(LIVE, 1)), roomHtml(site, 'b', room(LIVE, 1))]

    expect([typed, everywhere, everywhere.some(html => html?.includes('gone'))]).toEqual(['<p>Draft gone</p>', ['<p>Draft</p>', '<p>Draft</p>', '<p>Draft</p>', '<p>Draft</p>'], false])
  })

  test('every window, the admin\'s too, holds keys from the lock to the unlock', async () => {
    const { site, alice } = await ready()
    const admin = answersLocks(await site.open('b', 'admin'))
    await site.advance(1000)
    site.api.history[LIVE] = [entry('admin')]
    writeOutside(site, '<p>Outside</p>')
    hint(admin)
    await site.advance(5000)

    expect([lockingIn(alice), lockingIn(admin), unlockOf(admin)?.notice]).toEqual([['lock', 'unlock'], ['lock', 'unlock'], 'Changed outside the editor (by admin)'])
  })

  test('a cut window stays on its old room and gets the unlock with everyone else, and its typing after the cut is in neither the applied text nor the base, so it is shown, never applied', async () => {
    const { site, alice } = await ready()
    const bob = await site.open('b', 'bob')
    const own = ownChanges(bob.doc, () => false)
    await site.advance(1000)
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    await site.advance(1000)
    bob.type('cut')
    await site.advance(4000)
    alice.type('stale')
    await site.advance(5000)
    const unlock = unlockOf(bob)

    expect([bob.cut, unlock?.epoch, own.pastBase(unlock!.base), roomHtml(site, 'a', room(LIVE, 1)), roomHtml(site, 'b', room(LIVE, 1)), site.stored()]).toEqual([false, 1, true, '<p>Outside</p>', '<p>Outside</p>', '<p>Outside</p>'])
  })

  test('an outside op that aborts runs again at the next save\'s 412', async () => {
    const { site, alice, heard } = await ready()
    let locked = false
    alice.heard = (message) => {
      message.type === 'lock' && (locked = true)
      message.type === 'lock' && alice.send({ type: 'locked', opId: message.opId })
    }
    site.fault(({ request }) => locked && request.method === 'GET', 500, 4)
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    await site.advance(5000)
    const aborted = [heard.of('unlock').map(({ epochs }) => Object.values(epochs)), site.storedState()?.epoch]
    alice.type('next')
    await site.advance(6000)

    expect([aborted, heard.of('lock').length, site.stored(), site.storedState()?.epoch]).toEqual([[[[0]], 0], 2, '<p>Outside</p>', 1])
  })

  test.each([
    [[entry('Ann')], 'Changed outside the editor (by Ann)'],
    [[entry(null, 'Assistant')], 'Changed outside the editor (by Assistant)'],
    [[], 'Changed outside the editor'],
  ])('the notice reads "Changed outside the editor (by X)", or names nobody (%#)', async (entries, notice) => {
    const { site, alice } = await ready()
    site.api.history[LIVE] = entries
    writeOutside(site, '<p>Outside</p>')
    hint(alice)
    await site.advance(5000)

    expect(unlockOf(alice)?.notice).toBe(notice)
  })
})

describe('no change, and what else takes this path', () => {
  test('an outside write leaving the HTML unchanged only moves forVersion: no lock, no notice', async () => {
    const { site, alice, heard } = await ready()
    const writes = site.writes().length
    writeOutside(site, site.stored()!)
    hint(alice)
    await site.advance(5000)
    const moved = site.writes().slice(writes).map(({ request }) => request.body)
    alice.type('more')
    await site.advance(3000)

    expect([moved, heard.of('lock').length, alice.inbox, site.api.state?.forVersion, site.stored(), site.storedState()?.epoch]).toEqual([[{ forVersion: 2 }], 0, [], 3, '<p>Start more</p>', 0])
  })

  test('a scheduled publish going live runs as an outside op on D and P', async () => {
    const site = await createOwnerSite(drafted())
    const heard = heardOn(site)
    const pat = answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    site.api.publish()
    hint(pat)
    await site.advance(5000)

    expect([heard.of('lock').map(({ rooms }) => Object.keys(rooms).sort()), site.stored(), site.projected(), unlockOf(pat)?.epoch, unlockOf(dora)?.name, unlockOf(dora)?.epoch]).toEqual([[[pat.room, dora.room].sort()], '<p>Draft</p>', '<p>Draft</p>', 1, LIVE, 1])
  })

  test('a publish from outside reports the published version saved only to the rooms whose typing it holds, so a draft window with unsaved words is never told they saved', async () => {
    const reports: [string, string][] = []
    const site = await createOwnerSite({ ...drafted(), hooks: () => ({ report: (at, message) => reports.push([at, message]) }) })
    const pat = answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    site.api.publish()
    dora.type('unsaved')
    hint(pat)
    await site.advance(5000)
    const savedIn = (at: string) => reports.filter(([where, message]) => where === at && message.startsWith('{"saved"')).length

    expect([unlockOf(dora)?.name, savedIn(pat.room), savedIn(dora.room)]).toEqual([LIVE, 1, 0])
  })

  test('a cascade delete runs as an outside op', async () => {
    const { site, alice, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    site.api.remove(LIVE)
    alice.type('late')
    await site.advance(5000)

    expect([heard.of('lock').length, alice.inbox.at(-1), bob.inbox.at(-1)]).toEqual([1, { type: 'ended', name: LIVE }, { type: 'ended', name: LIVE }])
  })

  test('an assistant\'s or the API\'s own write runs as one outside op', async () => {
    const { site, alice, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    site.api.history[LIVE] = [entry(null, 'Assistant')]
    writeOutside(site, '<p>Written by the assistant</p>')
    alice.type('mine')
    bob.type('theirs')
    hint(alice)
    hint(bob)
    await site.advance(8000)

    expect([heard.of('lock').length, site.stored(), unlockOf(alice)?.notice, unlockOf(bob)?.notice]).toEqual([1, '<p>Written by the assistant</p>', 'Changed outside the editor (by Assistant)', 'Changed outside the editor (by Assistant)'])
  })
})

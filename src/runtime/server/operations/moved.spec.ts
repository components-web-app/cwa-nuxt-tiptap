import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, DRAFT, heardOn, runOp } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })
const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }
const unlockOf = (window: Window) => window.inbox.find(({ type }) => type === 'unlock') as Extract<Window['inbox'][number], { type: 'unlock' }> | undefined
const liveWrites = (site: OwnerSite) => site.writes().filter(({ url }) => url.endsWith(LIVE))

async function ready() {
  const kinds: string[] = []
  const site = await createOwnerSite({ ...drafted, hooks: () => ({ log: (event, fields) => event === 'lock' && kinds.push(String(fields?.kind)) }) })
  const pat = answersLocks(await site.open('a', 'pat'))
  await site.advance(1000)
  return { site, pat, kinds, heard: heardOn(site) }
}

async function handedOff() {
  const site = await createOwnerSite({ publishable: true })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  alice.type('first')
  await site.advance(3000)
  return site
}

describe('moved', () => {
  test('a draft made elsewhere turns P\'s next save into a moved op, writing nothing to P', async () => {
    const { site, pat, kinds } = await ready()
    const before = structuredClone(site.api.live)
    pat.type('typed')
    await site.advance(3000)

    expect([kinds, site.api.live, site.api.draft?.html, liveWrites(site).map(({ response }) => response?.status)]).toEqual([['moved'], before, '<p>Draft</p>', [412]])
  })

  test('a moved op locks P, cuts, and unlocks naming D', async () => {
    const { site, pat, heard } = await ready()
    const silent = await site.open('b', 'silent')
    await site.advance(1000)
    pat.type('typed')
    await site.advance(3000)

    expect([heard.of('lock').map(({ rooms }) => Object.keys(rooms)), heard.of('cut').map(({ conns }) => conns), heard.of('unlock').map(({ epochs, name }) => [epochs, name])]).toEqual([[[pat.room]], [[silent.id]], [[{ [pat.room]: 0 }, DRAFT]]])
  })

  test('P\'s windows with words no save held get the conflict message after a move', async () => {
    const { site, pat } = await ready()
    const own = ownChanges(pat.doc, () => false)
    const saved = answersLocks(await site.open('b', 'saved'))
    await site.advance(1000)
    pat.type('unsaved')
    await site.advance(3000)
    const [mine, theirs] = [unlockOf(pat)!, unlockOf(saved)!]

    expect([own.pastBase(mine.base, mine.prior), ownChanges(saved.doc, () => false).pastBase(theirs.base, theirs.prior)]).toEqual([true, false])
  })

  test('a window whose words P saved shows no conflict message after a move, though the new draft never held them', async () => {
    const site = await handedOff()
    const quiet = answersLocks(await site.open('a', 'quiet'))
    const own = ownChanges(quiet.doc, () => false)
    await site.advance(1000)
    quiet.type('saved')
    await site.advance(3000)
    await runOp(site, 'b', deleteDraft(), () => site.api.discard())
    site.api.draft = { iri: `${LIVE}-draft-9`, html: '<p>Elsewhere</p>', version: 1 }
    const pat = answersLocks(await site.open('a', 'pat'))
    await site.advance(1000)
    pat.type('unsaved')
    await site.advance(3000)
    const unlock = unlockOf(quiet)!

    expect([unlock.name, own.pastBase(unlock.base, unlock.prior)]).toEqual([`${LIVE}-draft-9`, false])
  })

  test('Keep mine after a move writes that window\'s version into D', async () => {
    const { site, pat } = await ready()
    pat.type('mine')
    await site.advance(3000)
    const kept = Y.encodeStateAsUpdate(pat.doc)
    pat.close()
    const moved = answersLocks(await site.open('a', 'pat', { iri: DRAFT }))
    await site.advance(1000)
    moved.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: moved.room, update: kept } })
    await site.advance(3000)

    expect([site.api.draft?.html, site.api.live.html]).toEqual(['<p>Start mine</p>', '<p>Start</p>'])
  })

  test('a window follows the unlock\'s name or its page\'s IRI, whichever comes first', async () => {
    const { site, pat } = await ready()
    const paged = answersLocks(await site.open('b', 'paged'))
    await site.advance(1000)
    site.redis.messages.hold()
    pat.type('typed')
    await site.advance(600)
    paged.close()
    const onDraft = answersLocks(await site.open('b', 'paged', { iri: DRAFT }))
    site.redis.messages.release()
    await site.advance(3000)

    expect([unlockOf(pat)?.name, unlockOf(pat)?.epoch, onDraft.room, onDraft.inbox.filter(({ type }) => type === 'unlock' || type === 'moved' || type === 'ended')]).toEqual([DRAFT, 0, room(DRAFT, 0), []])
  })

  test('draft and live save into their own rows, and a 412 on one never comes from the other', async () => {
    const site = await handedOff()
    const heard = heardOn(site)
    const pat = answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    pat.type('live')
    dora.type('draft')
    await site.advance(3000)
    pat.type('again')
    dora.type('again')
    await site.advance(3000)

    expect([site.api.live.html, site.api.draft?.html, site.api.state?.iri !== site.api.draftState?.iri, site.writes().filter(({ response }) => response?.status === 412), heard.of('lock')]).toEqual(['<p>Start live again</p>', '<p>Start first draft again</p>', true, [], []])
  })

  test('a takeover after a publish ends D\'s rooms, moves their windows to P, and moves a later join to D onto P', async () => {
    const site = await createOwnerSite({ ...drafted, servers: ['a', 'b'] })
    const anchor = answersLocks(await site.open('a', 'anchor'))
    await site.advance(1000)
    const dora = await site.open('b', 'dora', { iri: DRAFT })
    await site.advance(1000)
    await site.crash('a')
    site.api.publish()
    await site.advance(30_000)
    const late = await site.open('b', 'late', { iri: DRAFT, epoch: 0 })
    await site.advance(6000)

    expect([anchor.cut, site.owners(), dora.inbox.filter(({ type }) => type === 'moved' || type === 'ended').slice(0, 2).map(message => message.type === 'moved' ? [message.type, message.name] : [message.type]), late.inbox]).toEqual([false, ['b'], [['moved', LIVE], ['ended']], [{ type: 'moved', epoch: 1, name: LIVE }]])
  })
})

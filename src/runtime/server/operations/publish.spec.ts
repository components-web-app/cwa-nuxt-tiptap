import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { snapshotOf } from '../saving/save'
import { decodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, DRAFT, heardOn, publish, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })
const unlockOf = (window: Window) => window.inbox.find(({ type }) => type === 'unlock') as Extract<Window['inbox'][number], { type: 'unlock' }> | undefined

async function handedOff(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const reports: [string, string][] = []
  const site = await createOwnerSite({ publishable: true, hooks: () => ({ report: (at, message) => reports.push([at, message]) }), ...options })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  alice.type('first')
  await site.advance(3000)
  const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
  const pat = answersLocks(await site.open('a', 'pat'))
  await site.advance(1000)
  return { site, dora, pat, reports, heard: heardOn(site) }
}

const savedIn = (reports: [string, string][], at: string) => reports.filter(([where, message]) => where === at && message.startsWith('{"saved"')).map(([, message]) => JSON.parse(message).saved['@id'])

async function publishIt(site: OwnerSite) {
  return runOp(site, 'b', publish(), () => site.api.publish())
}

describe('publish and delete of D', () => {
  test.each([['the owner\'s server', 'a'], ['a linked server', 'b']])('a publish from %s whose windows all leave as it runs seeds what it published as its own work, through the publishing connection, with no outside op and no "Changed outside the editor"', async (_, at) => {
    const { site, dora, pat, heard } = await handedOff()
    const request = await startOp(site, at, publish())
    await untilGo(site, request)
    site.api.publish()
    dora.close()
    pat.close()
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(5000)

    expect([heard.of('lock').length, site.storedState()?.epoch, request.inbox.flatMap(message => message.type === 'unlock' ? [message.notice ?? ''] : [])]).toEqual([1, 2, ['']])
  })

  test('a publish moves D\'s and P\'s windows to P\'s new room, and D\'s row goes', async () => {
    const { site, dora, pat } = await handedOff()
    await publishIt(site)
    const epoch = site.storedState()!.epoch

    expect([[unlockOf(dora)?.name, unlockOf(dora)?.epoch], [unlockOf(pat)?.name, unlockOf(pat)?.epoch], epoch, site.api.stateOf(DRAFT), site.api.live.html, site.owner('a')!.versions().map(({ room: at }) => at)]).toEqual([[LIVE, 2], [LIVE, 2], 2, undefined, '<p>Start first</p>', [room(LIVE, 2)]])
  })

  test('a publish locks and cuts P\'s own connections too, and keeps them on their rooms', async () => {
    const { site, heard } = await handedOff()
    const silent = await site.open('a', 'silent')
    await site.advance(1000)
    await publishIt(site)

    expect([Object.keys(heard.of('lock')[0]!.rooms).sort(), heard.of('cut').flatMap(({ conns }) => conns), silent.cut]).toEqual([[room(DRAFT, 0), room(LIVE, 1)].sort(), [silent.id], false])
  })

  test('after a publish, the first typing is a handoff again', async () => {
    const { site } = await handedOff()
    await publishIt(site)
    const again = answersLocks(await site.open('a', 'again'))
    await site.advance(1000)
    again.type('second')
    await site.advance(3000)

    expect([site.api.live.html, site.api.draft?.iri, site.api.draft?.html, unlockOf(again)?.name]).toEqual(['<p>Start first</p>', `${LIVE}-draft-2`, '<p>Start first second</p>', `${LIVE}-draft-2`])
  })

  test('a delete of D locks D, cuts, deletes and unlocks naming P', async () => {
    const { site, dora, heard } = await handedOff()
    const silent = await site.open('b', 'silent', { iri: DRAFT })
    await site.advance(1000)
    await runOp(site, 'a', deleteDraft(), () => site.api.discard())

    expect([heard.of('lock').map(({ rooms }) => Object.keys(rooms)), heard.of('cut').flatMap(({ conns }) => conns), site.api.draft, [unlockOf(dora)?.name, unlockOf(dora)?.epoch], site.api.live.html]).toEqual([[[room(DRAFT, 0)]], [silent.id], undefined, [LIVE, 1], '<p>Start</p>'])
  })

  test('after a delete of D, D\'s windows move to P with D\'s cut save as base', async () => {
    const { site, dora } = await handedOff()
    dora.type('drafted')
    const request = await startOp(site, 'a', deleteDraft())
    await untilGo(site, request)
    const cut = decodeStateBlob(site.api.draftState?.state)!.y
    site.api.discard()
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(2000)

    expect(Y.equalSnapshots(Y.decodeSnapshot(unlockOf(dora)!.base), snapshotOf(cut))).toBe(true)
  })

  test('Keep mine after a delete of D writes into P and makes a draft again', async () => {
    const { site, dora } = await handedOff()
    dora.type('mine')
    await site.advance(3000)
    const kept = Y.encodeStateAsUpdate(dora.doc)
    await runOp(site, 'a', deleteDraft(), () => site.api.discard())
    dora.close()
    const back = answersLocks(await site.open('b', 'dora'))
    await site.advance(1000)
    back.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: back.room, update: kept } })
    await site.advance(3000)

    expect([site.api.live.html, site.api.draft?.iri, site.api.draft?.html, unlockOf(back)?.name]).toEqual(['<p>Start</p>', `${LIVE}-draft-2`, '<p>Start first mine</p>', `${LIVE}-draft-2`])
  })

  test('after a delete of D, P reopens at its own last save, with no draft word', async () => {
    const { site, pat } = await handedOff()
    await runOp(site, 'a', deleteDraft(), () => site.api.discard())
    const live = site.owner('a')!.version(LIVE)!

    expect([site.texts.toHtml(live.doc), site.texts.toHtml(pat.doc), live.published, site.owner('a')!.versions().length]).toEqual(['<p>Start</p>', '<p>Start</p>', false, 1])
  })

  test.each([['warm', false], ['cold', true]])('words only in a deleted draft never return, %s', async (_kind, cold) => {
    const { site, dora, pat } = await handedOff()
    dora.type('only')
    await site.advance(3000)
    await runOp(site, 'a', deleteDraft(), () => site.api.discard())
    if (cold) {
      dora.close()
      pat.close()
      await site.advance(30_000)
      answersLocks(await site.open('b', 'later'))
    }
    await site.advance(10_000)

    expect([site.api.live.html, site.api.draft, site.texts.toHtml(site.owners().map(name => site.owner(name)!.version(LIVE)!.doc)[0] ?? new Y.Doc())]).toEqual(['<p>Start</p>', undefined, '<p>Start</p>'])
  })

  test('the saver names D after a handoff, and P after a publish', async () => {
    const { site, reports } = await handedOff()
    const beforePublish = savedIn(reports, room(LIVE, 0))
    await publishIt(site)

    expect([beforePublish, savedIn(reports, room(DRAFT, 0)).at(-1), savedIn(reports, room(LIVE, 1)).at(-1)]).toEqual([[DRAFT], LIVE, LIVE])
  })

  test('a draft published elsewhere ends its rooms, moves its windows to P, and moves a later join to D onto P', async () => {
    const { site, dora } = await handedOff()
    site.api.publish()
    dora.type('late')
    await site.advance(3000)
    const late = await site.open('b', 'late', { iri: DRAFT, epoch: 0 })
    await site.advance(1000)

    expect([unlockOf(dora)?.name, late.inbox, site.owner('a')!.versions().map(({ iri }) => iri)]).toEqual([LIVE, [{ type: 'moved', epoch: 2, name: LIVE }], [LIVE]])
  })

  test('a fully saved window shows no conflict message after a publish', async () => {
    const { site, dora } = await handedOff()
    const own = ownChanges(dora.doc, () => false)
    dora.type('saved')
    await site.advance(3000)
    await publishIt(site)
    const unlock = unlockOf(dora)!

    expect(own.pastBase(unlock.base, unlock.prior)).toBe(false)
  })
})

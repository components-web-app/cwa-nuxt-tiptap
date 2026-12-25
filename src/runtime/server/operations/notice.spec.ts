import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { noticeOf } from './notice'
import { createOwnerSite, LIVE } from '../../../../test/utils/owner-site'
import type { OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, DRAFT, heardOn, publish, restore, runOp } from '../../../../test/utils/owner-ops'

const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }
const noticeIn = (window: Window) => (window.inbox.find(({ type }) => type === 'unlock') as { notice?: string } | undefined)?.notice
const restoreTo = (site: OwnerSite, html: string) => () => {
  site.api.live = { html, version: site.api.live.version + 1 }
}
const entry = (username: string | null, agent?: string) => ({ user: username === null ? null : { username }, agent: agent ? { name: agent } : null })

describe('notice', () => {
  test('every window but the actor\'s gets the op\'s notice', async () => {
    const site = await createOwnerSite()
    const alice = answersLocks(await site.open('a', 'alice'))
    const admin = answersLocks(await site.open('b', 'admin'))
    await site.advance(1000)
    site.api.history[LIVE] = [entry('Ann')]
    admin.send({ type: 'start', opId: 'op-1', op: restore() })
    await site.advance(2000)
    restoreTo(site, '<p>Earlier</p>')()
    admin.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(2000)

    expect([noticeIn(alice), admin.inbox.some(({ type }) => type === 'unlock'), noticeIn(admin)]).toEqual(['Restored by Ann', true, undefined])
  })

  test('a restore from History names the live version, and restores the draft beside it with the notice "Restored by X"', async () => {
    const site = await createOwnerSite(drafted)
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    site.api.history[LIVE] = [entry('Ann')]
    const heard = heardOn(site)
    await runOp(site, 'a', restore(), () => site.api.draft = { iri: DRAFT, html: '<p>Earlier</p>', version: site.api.draft!.version + 1 })
    await site.advance(5000)

    expect([heard.of('lock').map(({ opId, rooms }) => [opId, Object.keys(rooms).includes(dora.room)]), noticeIn(dora), site.projected(DRAFT)]).toEqual([[['op-1', true]], 'Restored by Ann', '<p>Earlier</p>'])
  })

  test('the notices read "Restored by X", "Published by X", "Deleted by X", "X kept their version"', async () => {
    const read: (string | undefined)[] = []
    for (const [op, change] of [[restore(), 'restore'], [publish(), 'publish'], [deleteDraft(), 'delete']] as const) {
      const site = await createOwnerSite(drafted)
      const watcher = answersLocks(await site.open('a', 'watcher', { iri: DRAFT }))
      const live = answersLocks(await site.open('a', 'live'))
      await site.advance(1000)
      site.api.history[LIVE] = [entry('Ann')]
      await runOp(site, 'b', op, () => change === 'restore' ? restoreTo(site, '<p>Earlier</p>')() : change === 'publish' ? site.api.publish() : site.api.discard())
      read.push(change === 'restore' ? noticeIn(live) : noticeIn(watcher))
    }
    const site = await createOwnerSite()
    const alice = answersLocks(await site.open('a', 'alice'))
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    site.api.history[LIVE] = [entry('Bob')]
    const mine = new Y.Doc()
    site.texts.replace(mine, '<p>Mine</p>')
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: bob.room, update: Y.encodeStateAsUpdate(mine) } })
    await site.advance(3000)
    read.push(noticeIn(alice))

    expect(read).toEqual(['Restored by Ann', 'Published by Ann', 'Deleted by Ann', 'Bob kept their version'])
  })

  test('the name is the newest change-history entry\'s, read through a connected relay', async () => {
    const site = await createOwnerSite()
    const alice = answersLocks(await site.open('b', 'alice'))
    await site.advance(1000)
    site.api.history[LIVE] = [entry(null, 'Assistant'), entry('Ann')]
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'), { cookie: 'admin' })
    const asked = site.calls.filter(({ url }) => url.includes('change_history_entries'))

    expect([noticeIn(alice), asked.map(({ server, request }) => [server, request.query?.resource, request.headers.cookie !== undefined])]).toEqual(['Restored by Assistant', [[expect.any(String), LIVE, true]]])
  })

  test('with no entry or no access, the notice names nobody', async () => {
    const read: (string | undefined)[] = []
    for (const refuse of [false, true]) {
      const site = await createOwnerSite()
      const alice = answersLocks(await site.open('a', 'alice'))
      await site.advance(1000)
      refuse && site.fault(({ url }) => url.includes('change_history_entries'), 403, 10)
      await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))
      read.push(noticeIn(alice))
    }

    expect(read).toEqual(['Restored', 'Restored'])
  })

  test('no notice offers Undo', () => {
    const kinds = ['publish', 'delete', 'restore', 'keep', 'outside'] as const

    expect(kinds.flatMap(kind => [noticeOf(kind), noticeOf(kind, 'Ann')]).filter(notice => /undo/i.test(notice))).toEqual([])
  })
})

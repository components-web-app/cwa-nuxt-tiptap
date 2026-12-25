import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from '../../co-editing/own-changes'
import { roomName } from '../../co-editing/room-name'
import { snapshotOf } from '../saving/save'
import { decodeStateBlob, encodeStateBlob } from '../text/state-blob'
import { readRow } from '../text/state-row'
import { loadRoom, RoomNotReady } from './load-room'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, DRAFT, heardOn, publish, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

const room = (iri: string, epoch: number) => roomName({ site: SITE, iri, field: 'html', epoch })
const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

const restoreTo = (site: OwnerSite, html: string) => () => {
  site.api.live = { html, version: site.api.live.version + 1 }
}
const unlockOf = (window: Window) => window.inbox.find(({ type }) => type === 'unlock') as Extract<Window['inbox'][number], { type: 'unlock' }> | undefined
const sameSnapshot = (base: Uint8Array | undefined, y: Uint8Array | undefined) => !!base && !!y && Y.equalSnapshots(Y.decodeSnapshot(base), snapshotOf(y))

async function storedAtGo(site: OwnerSite, op: Parameters<typeof startOp>[2], change: () => void, iris = [LIVE]) {
  const request = await startOp(site, 'b', op)
  await untilGo(site, request)
  const rows = iris.map(iri => site.storedState(iri)?.y)
  change()
  request.send({ type: 'done', opId: request.opId, ok: true })
  await site.advance(2000)
  return rows
}

describe('unlock', () => {
  test('the unlock is sent once the new room is seeded, never held up while the old room unloads, so nobody sees the text from before for longer', async () => {
    const { site, alice } = await ready()
    site.server('a').rooms.unloadSlowly(new Promise(() => {}))
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Restored</p>'))

    expect([unlockOf(alice)?.epoch, site.server('a').rooms.doc(room(LIVE, 1)).getXmlFragment('default').toString().includes('Restored')]).toEqual([1, true])
  })

  test('each relay flushes the document before it sends the unlock', async () => {
    const { site } = await ready()
    const bob = await site.open('b', 'bob')
    const flushedWhenTold: string[][] = []
    bob.heard = (message) => {
      message.type === 'lock' && bob.send({ type: 'locked', opId: message.opId })
      message.type === 'unlock' && flushedWhenTold.push([...site.flushed])
    }
    await runOp(site, 'a', restore(), restoreTo(site, '<p>Earlier</p>'))

    expect(flushedWhenTold).toEqual([[bob.room, bob.room]])
  })

  test('the unlock carries each new room\'s epoch, its base, its last save before the work and the version to belong on', async () => {
    const site = await createOwnerSite(drafted)
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    await runOp(site, 'a', publish(), () => site.api.publish())

    expect(unlockOf(dora)).toEqual({ type: 'unlock', opId: 'op-1', epoch: 1, base: expect.any(Uint8Array), prior: expect.any(Uint8Array), name: LIVE, notice: 'Published' })
  })

  test('after a restore, each room\'s base is its cut save', async () => {
    const { site, alice } = await ready()
    alice.type('word')
    const [cut] = await storedAtGo(site, restore(), restoreTo(site, '<p>Earlier</p>'))

    const doc = new Y.Doc()
    Y.applyUpdate(doc, cut!)

    expect([sameSnapshot(unlockOf(alice)?.base, cut), site.texts.toHtml(doc)]).toEqual([true, '<p>Start word</p>'])
  })

  test('after a restore whose cut save landed, words it saved and the restore removed never show the conflict message, and unsaved words past the cut do', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('a', 'bob'))
    await site.advance(3000)
    const saved = ownChanges(alice.doc, () => false)
    const late = ownChanges(bob.doc, () => false)
    alice.type('cut')
    await runOp(site, 'b', restore(), () => {
      bob.type('late')
      restoreTo(site, '<p>Earlier</p>')()
    })
    const [aliceUnlock, bobUnlock] = [unlockOf(alice), unlockOf(bob)]

    expect([saved.pastBase(aliceUnlock!.base, aliceUnlock!.prior), late.pastBase(bobUnlock!.base, bobUnlock!.prior)]).toEqual([false, true])
  })

  test('words the cut save of a Keep mine saved, then the keep replaced, never show the conflict message', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(3000)
    const typed = ownChanges(alice.doc, () => false)
    alice.type('cut')
    const mine = new Y.Doc()
    site.texts.replace(mine, '<p>Mine</p>')
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: bob.room, update: Y.encodeStateAsUpdate(mine) } })
    await site.advance(5000)
    const unlock = unlockOf(alice)!

    expect([site.stored(), typed.pastBase(unlock.base, unlock.prior)]).toEqual(['<p>Mine</p>', false])
  })

  test('after a keep, each room\'s base is the stored state the seed was built from', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    const mine = new Y.Doc()
    site.texts.replace(mine, '<p>Mine</p>')
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: bob.room, update: Y.encodeStateAsUpdate(mine) } })
    await site.advance(3000)
    const kept = site.writes().find(({ request }) => request.body && 'html' in (request.body as object))!
    const state = (kept.request.body as { collaborationStates: { html: { state: string } } }).collaborationStates.html.state

    expect(sameSnapshot(unlockOf(bob)?.base, decodeStateBlob(state)?.y)).toBe(true)
  })

  test('bases are keyed by each window\'s old room, and after a publish D\'s windows get D\'s cut save, P\'s windows P\'s', async () => {
    const site = await createOwnerSite(drafted)
    const heard = heardOn(site)
    const pat = answersLocks(await site.open('a', 'pat'))
    const dora = answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    dora.type('drafted')
    const [live, draft] = await storedAtGo(site, publish(), () => site.api.publish(), [LIVE, DRAFT])

    expect([Object.keys(heard.of('unlock')[0]!.bases).sort(), sameSnapshot(unlockOf(pat)?.base, live), sameSnapshot(unlockOf(dora)?.base, draft), sameSnapshot(unlockOf(dora)?.base, live)]).toEqual([[dora.room, pat.room].sort(), true, true, false])
  })

  test('after an outside op, the base is the last save before the op', async () => {
    const { site, alice, heard } = await ready()
    alice.type('saved')
    await site.advance(3000)
    const last = site.storedState()!.y
    alice.type('unsaved')
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    await site.advance(6000)

    expect([heard.of('unlock').length, sameSnapshot(unlockOf(alice)?.base, last), site.stored()]).toEqual([1, true, '<p>Outside</p>'])
  })

  test('loading `@n` fails until the row\'s epoch is n, and the provider retries', async () => {
    const doc = new Y.Doc()
    const at = (epoch: number) => readRow({ '@id': 'r', 'state': encodeStateBlob({ y: Y.encodeStateAsUpdate(doc), epoch, term: 1 }), 'htmlHash': 'h', '_metadata': { version: 1 } })
    let row = at(1)
    const load = () => loadRoom(room(LIVE, 2), async () => row)
    const early = await load().catch(error => error)
    row = at(2)
    const loaded = await load()
    row = at(3)

    expect([early instanceof RoomNotReady, 'y' in loaded, await load()]).toEqual([true, true, { moved: 3 }])
  })

  test('a relay loads a room with the joining window\'s own cookie', async () => {
    const { site, alice } = await ready()
    const from = site.calls.length
    const loaded = await site.server('a').owning.relay.load(alice.id, alice.room)

    expect(['y' in loaded, site.calls.slice(from).map(({ request }) => request.headers.cookie)]).toEqual([true, ['alice']])
  })

  test('a join to an older room is answered `moved(n)`', async () => {
    const { site } = await ready()
    answersLocks(await site.open('b', 'bob'))
    await runOp(site, 'a', restore(), restoreTo(site, '<p>Earlier</p>'))
    const late = await site.open('b', 'late', { epoch: 0 })
    await site.advance(100)

    expect([late.inbox, site.server('b').owning.relay.holds(late.id)]).toEqual([[{ type: 'moved', epoch: 1 }], false])
  })

  test('a join to a version that has gone is moved to P, so a window reconnecting with unsaved words is shown them', async () => {
    const site = await createOwnerSite(drafted)
    answersLocks(await site.open('b', 'dora', { iri: DRAFT }))
    await site.advance(1000)
    await runOp(site, 'a', publish(), () => site.api.publish())
    const late = await site.open('b', 'late', { iri: DRAFT, epoch: 0 })
    await site.advance(100)

    expect([late.inbox, await late.joined]).toEqual([[{ type: 'moved', epoch: 1, name: LIVE }], { moved: 1, name: LIVE }])
  })

  test('an old-epoch room is let go by the owner once the op moves on', async () => {
    const { site, alice } = await ready()
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))

    expect([site.server('a').rooms.direct.disconnected, site.server('a').rooms.direct.opened]).toEqual([[alice.room], [alice.room, room(LIVE, 1)]])
  })

  test('a window leaving an old-epoch room never brings its typing into the new room', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))
    bob.type('stale')
    bob.close()
    alice.close()
    await site.advance(5000)

    expect([site.texts.toHtml(site.server('a').rooms.doc(room(LIVE, 1))), site.stored()]).toEqual(['<p>Earlier</p>', '<p>Earlier</p>'])
  })

  test('updates from an old epoch never reach the new room', async () => {
    const { site, alice } = await ready()
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))
    alice.type('stale')
    await site.advance(5000)

    expect([site.texts.toHtml(site.server('a').rooms.doc(room(LIVE, 1))), site.stored()]).toEqual(['<p>Earlier</p>', '<p>Earlier</p>'])
  })

  test('a cut save still queued when an op moves the epoch never writes its old document', async () => {
    const { site, alice } = await ready()
    await site.advance(3000)
    site.fault(({ request }) => request.method === 'PATCH' && !!request.body && 'html' in (request.body as object), { delay: 25000 })
    alice.type('late')
    await site.advance(3000)
    const request = await startOp(site, 'b', restore())
    await site.advance(1000)
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    await site.advance(40000)
    const stateOf = (body: unknown) => decodeStateBlob((body as { state?: string }).state ?? (body as { collaborationStates?: { html: { state: string } } }).collaborationStates?.html.state)
    const moved = site.writes().filter(({ request }) => (stateOf(request.body)?.epoch ?? 0) > 0)

    expect([request.inbox.some(({ type }) => type === 'fail'), site.stored(), moved.length > 0, moved.some(({ request }) => JSON.stringify(request.body).includes('late'))]).toEqual([true, '<p>Outside</p>', true, false])
  })
})

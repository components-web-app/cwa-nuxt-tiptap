import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { roomName } from '../../co-editing/room-name'
import { createOwnerSite, LIVE, SITE, typeInto } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite, Window } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, heardOn, passing, restore, startOp, untilGo } from '../../../../test/utils/owner-ops'
import type { HeldMessage } from '../../../../test/utils/fake-redis'
import type { Operation } from '../../co-editing/protocol'

const ROOM = roomName({ site: SITE, iri: LIVE, field: 'html', gen: 0 })
const LEASE = `${SITE}:owner:${LIVE}#html`
const RESTORED = '<p>Restored text</p>'
const isState = ({ url }: Call) => url.includes('/_/collaboration_states')
const isEditRow = (call: Call) => isState(call) && call.request.method === 'PATCH' && (call.request.body as { htmlHash?: string }).htmlHash !== undefined && 'forVersion' in (call.request.body as object)
const isSave = (call: Call) => call.url.endsWith(LIVE) && call.request.method === 'PATCH'
const toRoomOn = (server: string) => ({ channel, to }: HeldMessage) => channel.startsWith('hocuspocus:') && to === `rooms:${server}`

async function typedTogether() {
  const site = await createOwnerSite()
  const heard = heardOn(site)
  const alice = await site.open('a', 'alice', { prepare: answersLocks })
  await site.advance(1000)
  alice.type('typed')
  await site.advance(3000)
  const bob = await site.open('b', 'bob', { prepare: answersLocks })
  await site.advance(1000)
  return { site, heard, alice, bob }
}

async function restoring(site: OwnerSite, fault: (site: OwnerSite) => void) {
  const request = await startOp(site, 'a', restore())
  await untilGo(site, request)
  site.api.live = { html: RESTORED, version: site.api.live.version + 1 }
  fault(site)
  request.send({ type: 'done', opId: request.opId, ok: true })
  return request
}

async function until(site: OwnerSite, done: () => boolean, within = 30_000) {
  for (let waited = 0; waited < within && !done(); waited += 100) {
    await site.advance(100)
  }
  return done()
}

const textOf = (site: OwnerSite, doc: Y.Doc) => site.texts.toHtml(doc)
const forkIn = (site: OwnerSite) => site.storedState()!.y

function forked(y: Uint8Array) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, y)
  return doc
}

function converged(site: OwnerSite, servers: string[], windows: Window[]) {
  return [...servers.map(name => textOf(site, site.server(name).rooms.docs.get(ROOM) ?? new Y.Doc())), ...windows.map(window => window.html()), site.stored(), site.projected()]
}

const outsideOps = (heard: ReturnType<typeof heardOn>) => heard.of('unlock').filter(({ opId, notice }) => opId.startsWith('outside ') && notice).map(({ notice }) => notice)

describe('a take on a server whose room is already held', () => {
  test('whose row holds an op\'s edit the room never took, when the lease is lost between that row write landing and its edit going into the room, puts the row\'s edit in once, with no outside op', async () => {
    const { site, heard } = await typedTogether()
    await restoring(site, (at) => {
      at.fault((call) => {
        if (!isEditRow(call)) {
          return false
        }
        at.clock.pause('a')
        at.redis.client('test:lease').del(LEASE)
        return true
      }, { delay: 30_000, landsAt: 0 })
    })
    const landed = await until(site, () => site.projected() === RESTORED)
    const fork = forkIn(site)
    await until(site, () => site.owners().includes('b') && textOf(site, site.server('b').rooms.doc(ROOM)) === RESTORED)
    await site.clock.resume('a')
    await site.advance(5000)

    expect([landed, site.owners(), Y.snapshotContainsUpdate(Y.snapshot(site.server('b').rooms.doc(ROOM)), fork), outsideOps(heard), converged(site, ['b'], [])]).toEqual([true, ['b'], true, [], Array.from({ length: 3 }, () => RESTORED)])
  })

  test('after the owner puts in an edit whose row write\'s outcome stayed unknown, then lands late, and hands the text over, takes the row in with nothing doubled and no outside op', async () => {
    const { site, heard, alice, bob } = await typedTogether()
    const request = await restoring(site, at => at.fault(isEditRow, { delay: 1000, landsAt: 4000 }, 3))
    const landed = await until(site, () => site.projected() === RESTORED)
    const fork = forkIn(site)
    request.close()
    alice.close()
    await site.owner('a')!.release()
    const again = await site.open('b', 'alice', { doc: alice.doc, prepare: answersLocks })
    await until(site, () => site.owners().includes('b'))
    await site.advance(5000)

    expect([landed, site.owners(), Y.snapshotContainsUpdate(Y.snapshot(site.server('b').rooms.doc(ROOM)), fork), outsideOps(heard), converged(site, ['b'], [again, bob])]).toEqual([true, ['b'], true, [], Array.from({ length: 5 }, () => RESTORED)])
  })
})

describe('an edit given up on whose write lands late', () => {
  async function lateLanding(given: (site: OwnerSite) => Promise<unknown>, landedWhen: (site: OwnerSite) => boolean) {
    const site = await createOwnerSite()
    const heard = heardOn(site)
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('typed')
    await site.advance(3000)
    await given(site)
    const landed = await until(site, () => landedWhen(site))
    site.redis.messages.hold()
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await passing(site, 10_000, toRoomOn('a'))
    site.redis.messages.release()
    await site.advance(5000)
    return { site, heard, landed, alice, bob }
  }

  test('to a row, put in once its outcome stayed unknown, while a second server loads, leaves every room on the stored HTML once, with nothing doubled and no outside op', async () => {
    const { site, heard, landed, alice, bob } = await lateLanding(async (at) => {
      await restoring(at, () => at.fault(isEditRow, { delay: 1000, landsAt: 3500 }, 3))
    }, at => at.projected() === RESTORED)

    expect([landed, outsideOps(heard), converged(site, ['a', 'b'], [alice, bob])]).toEqual([true, [], Array.from({ length: 6 }, () => RESTORED)])
  })

  test('as a full save carrying the op\'s edit, while a second server loads before the read again\'s outside op, leaves every room on the stored HTML once, with nothing doubled', async () => {
    const { site, heard, landed, alice, bob } = await lateLanding(async (at) => {
      const room = at.owner('a')!.room()!
      const copy = new Y.Doc({ gc: false })
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(room.doc))
      copy.transact(() => at.texts.replace(copy, '<p>Kept words</p>'))
      const keep: Operation = { kind: 'keep', room: ROOM, update: Y.encodeStateAsUpdate(copy), seen: Y.encodeSnapshot(Y.snapshot(room.doc)) }
      at.fault(call => isSave(call) && JSON.stringify(call.request.body).includes('Kept words'), { delay: 1000, landsAt: 3500 }, 3)
      await startOp(at, 'a', keep)
    }, at => at.stored() === '<p>Kept words</p>')

    expect([landed, site.stored(), outsideOps(heard), converged(site, ['a', 'b'], [alice, bob])]).toEqual([true, '<p>Kept words</p>', ['Changed outside the editor'], Array.from({ length: 6 }, () => '<p>Kept words</p>')])
  })
})

describe('loading a room', () => {
  test('a peer\'s state that reaches the owner after it put its own row in leaves one copy of the text', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('typed')
    await site.advance(3000)
    const saved = site.projected()
    site.redis.messages.hold()
    site.clock.pause('a')
    await site.redis.client('test:lease').del(LEASE)
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await passing(site, 10_000, toRoomOn('b'))
    const before = [site.owners().includes('b'), textOf(site, site.server('b').rooms.doc(ROOM)), site.redis.messages.waiting.some(toRoomOn('b'))]
    site.redis.messages.release()
    await site.clock.resume('a')
    await site.advance(5000)

    expect([saved, before, converged(site, ['a', 'b'], [alice, bob])]).toEqual([alice.html(), [true, alice.html(), true], Array.from({ length: 6 }, () => alice.html())])
  })

  test('two servers loading at once with no owner both open, from one owner, with no wait on each other', async () => {
    const site = await createOwnerSite()
    const [alice, bob] = await Promise.all([site.open('a', 'alice'), site.open('b', 'bob')])
    await site.advance(1000)

    expect([alice.closed, bob.closed, site.owners().length, alice.html(), bob.html()]).toEqual([undefined, undefined, 1, '<p>Start</p>', '<p>Start</p>'])
  })
})

describe('an op\'s edit whose row write is refused or hangs, its owner standing down before its next save', () => {
  test('an outside op whose row write is refused, then a change from outside back again, keeps that change once the next owner loads (V2)', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    site.fault(isEditRow, 409)
    site.api.live = { html: '<p>Start</p><p>outside</p>', version: site.api.live.version + 1 }
    alice.send({ type: 'refresh' })
    await site.advance(2000)
    site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    site.redis.restart()
    await site.advance(30_000)
    const bob = await site.open('a', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    bob.type('more')
    await site.advance(5000)

    expect([site.owners(), site.stored()]).toEqual([['a'], '<p>Start more</p>'])
  })

  test('a restore whose row write hangs, then a change from outside back again, keeps that change once the next owner loads, the window whose lock it never ended rejoining (V3)', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    await restoring(site, at => at.fault(isEditRow, 'hang'))
    await site.advance(2000)
    const restored = site.stored()
    site.api.live = { html: '<p>Start</p>', version: site.api.live.version + 1 }
    site.redis.restart()
    await site.advance(30_000)
    const bob = await site.open('a', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    bob.type('more')
    await site.advance(5000)

    expect([restored, site.owners(), site.stored(), alice.closed]).toEqual([RESTORED, ['a'], '<p>Start more</p>', 'redis'])
  })
})

describe('an owner paused after its op\'s edit reached its room, that edit held in Redis', () => {
  test('until a second server took over and loaded, puts the edit in once, with nothing doubled, the window whose lock it never ended rejoining (V7)', async () => {
    const site = await createOwnerSite()
    await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    let captured: unknown[] = []
    let armed = false
    await restoring(site, (at) => {
      armed = true
      at.fault((call) => {
        if (armed && call.request.method === 'GET' && call.url.endsWith(LIVE)) {
          armed = false
          at.redis.messages.hold()
        }
        return false
      }, 'hang', 1000)
      at.fault((call) => {
        if (!isEditRow(call)) {
          return false
        }
        captured = [...at.redis.messages.waiting]
        at.clock.pause('a')
        at.redis.client('test:lease').del(LEASE)
        return true
      }, 'hang')
    })
    await site.advance(500)
    await passing(site, 40_000, message => captured.includes(message))
    const before = textOf(site, site.server('b').rooms.doc(ROOM))
    const owners = site.owners()
    site.redis.messages.release()
    await site.clock.resume('a')
    await site.advance(10_000)

    expect([owners, before, textOf(site, site.server('b').rooms.doc(ROOM)), bob.closed, site.stored()]).toEqual([['b'], RESTORED, RESTORED, 'expired', RESTORED])
  })
})

describe('an owner that stood down after a Delete draft\'s go, with its edit\'s row write unanswered', () => {
  const isLiveEditRow = (site: OwnerSite) => (call: Call) => isEditRow(call) && (call.request.body as { htmlHash: string }).htmlHash === site.texts.hash('<p>Start</p>')
  const contentWrites = (site: OwnerSite, from: number) => site.writes().slice(from).filter(call => !isState(call)).map(({ request }) => request.body)

  async function deletedThenStoodDown() {
    const site = await createOwnerSite({ publishable: true })
    const heard = heardOn(site)
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    const drafted = site.api.draft?.html
    const request = await startOp(site, 'a', deleteDraft())
    await untilGo(site, request)
    site.api.discard()
    site.fault(isLiveEditRow(site), 'hang')
    const from = site.writes().length
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(2000)
    return { site, heard, alice, drafted, from }
  }

  test('takes the text again and puts the live text in by an outside op, never saving the deleted draft\'s words', async () => {
    const { site, heard, alice, drafted, from } = await deletedThenStoodDown()
    site.redis.restart()
    await site.advance(30_000)
    const again = await site.open('a', 'alice', { doc: alice.doc, prepare: answersLocks })
    await site.advance(10_000)

    expect([drafted, site.owners(), outsideOps(heard), contentWrites(site, from), site.api.draft, converged(site, ['a'], [again])]).toEqual(['<p>Start drafted</p>', ['a'], ['Changed outside the editor'], [], undefined, Array.from({ length: 4 }, () => '<p>Start</p>')])
  })

  test('whose row write lands only after a change from outside, takes the text again with the row\'s edit in once and the change from outside in by an outside op', async () => {
    const site = await createOwnerSite({ publishable: true })
    const heard = heardOn(site)
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    const request = await startOp(site, 'a', deleteDraft())
    await untilGo(site, request)
    site.api.discard()
    site.fault(isLiveEditRow(site), { delay: 20_000, landsAt: 3000 })
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(1000)
    site.api.live = { html: '<p>Start</p><p>Outside</p>', version: site.api.live.version + 1 }
    await site.advance(3000)
    const row = site.storedState()!
    site.redis.restart()
    await site.advance(30_000)
    const again = await site.open('a', 'alice', { doc: alice.doc, prepare: answersLocks })
    await site.advance(10_000)

    expect([site.texts.toHtml(forked(row.y)), site.owners(), Y.snapshotContainsUpdate(Y.snapshot(site.server('a').rooms.doc(ROOM)), row.y), outsideOps(heard), site.api.draft, converged(site, ['a'], [again])]).toEqual(['<p>Start</p>', ['a'], true, ['Changed outside the editor'], undefined, Array.from({ length: 4 }, () => '<p>Start</p><p>Outside</p>')])
  })

  test.each([['before', 'first'], ['after', 'last']] as const)('on another server, with the peers\' state arriving %s the outside read, takes the text and puts the live text in by an outside op, never saving the deleted draft\'s words', async (_when, peers) => {
    const { site, heard, drafted, from } = await deletedThenStoodDown()
    site.clock.pause('a')
    site.redis.client('test:lease').del(LEASE)
    peers === 'first' && site.fault(call => call.server === 'b' && call.request.method === 'GET' && call.url.endsWith(LIVE), { delay: 1000 })
    peers === 'last' && site.redis.messages.hold()
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    for (let waited = 0; waited < 40_000 && !outsideOps(heard).length; waited += 100) {
      site.redis.messages.deliver(message => !toRoomOn('b')(message))
      await site.advance(100)
    }
    site.redis.messages.release()
    await site.clock.resume('a')
    await site.advance(30_000)
    const again = await site.open('b', 'bob', { doc: bob.doc, prepare: answersLocks })
    await site.advance(10_000)

    expect([drafted, bob.closed, site.owners(), outsideOps(heard), contentWrites(site, from), site.api.draft, converged(site, ['b'], [again])]).toEqual(['<p>Start drafted</p>', 'expired', ['b'], ['Changed outside the editor'], [], undefined, Array.from({ length: 4 }, () => '<p>Start</p>')])
  })
})

describe('Keep mine after a Delete seen on rejoining', () => {
  async function deletedWhileAway() {
    const site = await createOwnerSite({ publishable: true })
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    const request = await startOp(site, 'a', deleteDraft())
    await untilGo(site, request)
    site.api.discard()
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(3000)
    const away = 2 ** 52 + 77
    const bob = await site.open('b', 'bob', { prepare: answersLocks, ids: [away] })
    await site.advance(1000)
    const typed = new Y.Doc({ gc: false })
    Y.applyUpdate(typed, Y.encodeStateAsUpdate(bob.doc))
    const fresh = Y.encodeStateVector(typed)
    return { site, bob, typed, fresh, away }
  }

  function keepOwn(window: Window, typed: Y.Doc, fresh: Uint8Array, opId: string) {
    window.send({ type: 'start', opId, op: { kind: 'keep', room: window.room, update: Y.encodeStateAsUpdate(typed), seen: Y.encodeSnapshot(Y.snapshot(window.doc)), own: Y.encodeStateAsUpdate(typed, fresh), at: 0 } })
  }

  test('puts in only the window\'s own typing, under its own editor ID, never the deleted draft\'s words', async () => {
    const { site, bob, typed, fresh, away } = await deletedWhileAway()
    typed.clientID = away
    typeInto(typed, 'mine')
    keepOwn(bob, typed, fresh, 'keep-1')
    await site.advance(5000)

    expect([site.api.draft?.html, bob.inbox.filter(({ type }) => type === 'fail')]).toEqual(['<p>Start mine</p>', []])
  })

  test('is refused when its own update holds typing under an editor ID that isn\'t the window\'s', async () => {
    const { site, bob, typed, fresh } = await deletedWhileAway()
    typed.clientID = 2 ** 52 + 78
    typeInto(typed, 'mine')
    keepOwn(bob, typed, fresh, 'keep-1')
    await site.advance(5000)

    expect([site.api.draft?.html, bob.inbox.filter(({ type }) => type === 'fail').map(message => 'reason' in message && message.reason)]).toEqual([undefined, ['refused']])
  })
})

describe('a Delete whose owner loses the text', () => {
  test('between the module deleting the draft and the edit\'s save is still named by the owner that takes the text next', async () => {
    const site = await createOwnerSite({ publishable: true })
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    alice.type('drafted')
    await site.advance(3000)
    const request = await startOp(site, 'a', deleteDraft(), 'op-del')
    await untilGo(site, request)
    site.api.discard()
    site.fault((call) => {
      if (!isEditRow(call) && !isSave(call)) {
        return false
      }
      site.clock.pause('a')
      site.redis.client('test:lease').del(LEASE)
      return true
    }, { delay: 30_000, status: 503 })
    request.send({ type: 'done', opId: 'op-del', ok: true })
    await site.open('b', 'bob', { prepare: answersLocks })
    await until(site, () => site.owners().includes('b'))
    await site.advance(10_000)
    const carol = await site.open('b', 'carol', { prepare: answersLocks })
    await site.advance(1000)
    carol.send({ type: 'hello' })
    await site.advance(1000)
    await site.clock.resume('a')

    expect(carol.inbox.filter(({ type }) => type === 'hello').map(hello => 'deletes' in hello && hello.deletes?.map(({ opId }) => opId))).toEqual([['op-del']])
  })
})

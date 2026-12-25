import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { encodeMessage } from '../../co-editing/protocol'
import { createOwnerSite } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import type { HeldMessage } from '../../../../test/utils/fake-redis'
import { answersLocks, DRAFT, heardOn, OP, passing, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

async function goAfter(site: OwnerSite, request: Awaited<ReturnType<typeof startOp>>) {
  const from = site.clock.now()
  for (let waited = 0; waited < 5000 && !request.told('go').length; waited += 100) {
    await site.advance(100)
  }
  return site.clock.now() - from
}

const clientsIn = (y: Uint8Array) => [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(y)).keys()]

const writes = (site: OwnerSite) => site.writes().filter(({ request }) => request.method === 'PATCH' && !request.headers['if-match']?.startsWith('W'))

describe('wait and cut', () => {
  test('the owner waits for every acked connection\'s reply, or 1.5 s', async () => {
    const { site } = await ready()
    const bob = await site.open('b', 'bob')
    bob.heard = message => message.type === 'lock' && site.clock.after(700, () => bob.send({ type: 'locked', opId: message.opId }))
    const early = await goAfter(site, await startOp(site, 'b', restore(), 'op-1', 'admin-1'))
    await site.advance(40_000)
    bob.heard = undefined
    const late = await goAfter(site, await startOp(site, 'b', restore(), 'op-2', 'admin-2'))

    expect([early, late]).toEqual([700, 1500])
  })

  test('with no linked server, the cut comes once its own windows reply', async () => {
    const site = await createOwnerSite({ servers: ['a'] })
    answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    const at = await goAfter(site, await startOp(site, 'a', restore()))

    expect(at).toBe(0)
  })

  test('a restore from History while one window\'s sends are lost cuts that window, restores the draft, unlocks everyone, and no later save writes the old text over it', async () => {
    const site = await createOwnerSite({ publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } })
    const alice = answersLocks(await site.open('a', 'alice', { iri: DRAFT }))
    const bob = await site.open('b', 'bob', { iri: DRAFT })
    await site.advance(1000)
    alice.type('two words')
    await site.advance(5000)
    bob.offline()
    bob.type('mine')
    const heard = heardOn(site)
    const restored = () => site.api.draft = { iri: DRAFT, html: '<p>Earlier</p>', version: site.api.draft!.version + 1 }
    await runOp(site, 'a', restore(), restored)
    await site.advance(3000)
    const unlocked = [alice, bob].map(window => window.inbox.some(message => message.type === 'unlock' && message.epoch === 1))
    const told = bob.inbox.find(message => message.type === 'unlock')
    const base = told?.type === 'unlock' ? Y.decodeSnapshot(told.base) : undefined
    const mineSaved = (base?.sv.get(bob.doc.clientID) ?? 0) >= Y.getState(bob.doc.store, bob.doc.clientID)
    bob.online()
    bob.type('again')
    await site.advance(15_000)

    expect([heard.of('cut').map(({ conns }) => conns), unlocked, told?.type === 'unlock' && told.notice, mineSaved, site.api.draft?.html, site.projected(DRAFT)]).toEqual([[[bob.id]], [true, true], 'Restored', false, '<p>Earlier</p>', '<p>Earlier</p>'])
  })

  test('an unreplied connection is sent `cut`, and its relay keeps it on its room', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    await runOp(site, 'a', restore())

    expect([heard.of('cut').map(({ conns }) => conns), bob.cut, site.server('b').owning.relay.holds(bob.id)]).toEqual([[[bob.id]], false, true])
  })

  test('a relay that never acked is fenced by the epoch, and its windows learn by `moved`', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    site.redis.messages.hold()
    const toB = ({ channel, to }: HeldMessage) => channel === OP && to === 'b:subscriber'
    const request = await startOp(site, 'a', restore())
    await passing(site, 2000, toB)
    site.api.live = { html: '<p>Restored</p>', version: site.api.live.version + 1 }
    request.send({ type: 'done', opId: request.opId, ok: true })
    await passing(site, 2000, toB)
    site.redis.messages.drop(toB)
    site.redis.messages.release()
    await site.advance(6000)

    expect([[...new Set(bob.inbox.map(({ type }) => type))], bob.inbox.find(({ type }) => type === 'moved')]).toEqual([['moved'], { type: 'moved', epoch: 1 }])
  })

  test('a silent linked server delays an op by 1.5 s at most', async () => {
    const { site } = await ready()
    await site.open('b', 'bob')
    site.redis.messages.hold()
    const request = await startOp(site, 'a', restore())
    const fromB = ({ channel, message }: HeldMessage) => channel === OP && JSON.parse(message).server === 'b'
    let waited = 0
    for (; waited < 5000 && !request.told('go').length; waited += 100) {
      site.redis.messages.deliver(message => !fromB(message))
      await site.advance(100)
    }

    expect(waited).toBe(1500)
  })

  test('a reply from another room is dropped', async () => {
    const { site, alice } = await ready()
    alice.heard = undefined
    const request = await startOp(site, 'a', restore())
    const other = new Y.Doc()
    site.texts.replace(other, '<p>Elsewhere</p>')
    await site.redis.client('test').publish(OP, encodeMessage('op', { type: 'reply', term: site.owner('a')!.term, opId: request.opId, conn: alice.id, room: `${alice.room.replace('@0', '')}x@0`, update: Y.encodeStateAsUpdate(other) }))
    await site.advance(2000)
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(2000)

    expect(site.stored()).toBe('<p>Start</p>')
  })

  test('the cut holds words typed on three servers, deletes included', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'] })
    const alice = answersLocks(await site.open('a', 'alice'))
    const bob = answersLocks(await site.open('b', 'bob'))
    const carol = answersLocks(await site.open('c', 'carol'))
    await site.advance(1000)
    site.redis.messages.hold()
    alice.type('one')
    bob.type('two')
    carol.type('three')
    alice.erase(4)
    const request = await startOp(site, 'a', restore())
    await passing(site, 2000, ({ channel }) => channel.startsWith('hocuspocus:'))
    const cut = site.stored()
    site.redis.messages.release()
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(2000)

    expect(cut?.match(/\w+/g)?.filter(word => word !== 'p').sort()).toEqual(['Start', 'three', 'two'])
  })

  test('an update after the cut is never in the seed, nor doubled', async () => {
    const { site } = await ready()
    const bob = await site.open('b', 'bob')
    const request = await startOp(site, 'a', restore())
    await site.advance(1600)
    bob.type('late')
    Y.applyUpdate(site.server('b').rooms.doc(bob.room), Y.encodeStateAsUpdate(bob.doc))
    await site.advance(500)
    site.api.live = { html: '<p>Restored</p>', version: site.api.live.version + 1 }
    request.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(3000)

    expect([site.projected(), site.stored(), site.storedState()?.epoch, clientsIn(site.storedState()!.y).includes(bob.doc.clientID)]).toEqual(['<p>Restored</p>', '<p>Restored</p>', 1, false])
  })

  test('a window closing after its `locked` has its typing in the cut', async () => {
    const { site } = await ready()
    const bob = await site.open('b', 'bob')
    site.redis.messages.hold()
    bob.heard = (message) => {
      if (message.type === 'lock') {
        bob.type('closing')
        bob.send({ type: 'locked', opId: message.opId })
        bob.close()
      }
    }
    const request = await startOp(site, 'a', restore())
    await passing(site, 1000, ({ channel }) => channel.startsWith('hocuspocus:'))

    expect([request.told('go').length, site.stored()]).toEqual([1, '<p>Start closing</p>'])
  })

  test('each room\'s cut is saved, so History has everyone\'s latest work', async () => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    alice.type('one')
    bob.type('two')
    const request = await startOp(site, 'a', restore())
    await untilGo(site, request)

    expect(site.stored()?.match(/\w+/g)?.filter(word => word !== 'p').sort()).toEqual(['Start', 'one', 'two'])
  })

  test('a cut save is authored by a typist whose words it carries', async () => {
    const { site } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    bob.type('mine')
    const from = site.writes().length
    const request = await startOp(site, 'a', restore())
    await untilGo(site, request)

    expect(site.writes().slice(from).map(({ request: sent }) => [sent.headers.cookie, sent.headers['x-cwa-background']])).toEqual([['bob', undefined]])
  })

  test('a cut save meeting an outside write is dropped, and the op folds that write in', async () => {
    const { site, alice, heard } = await ready()
    alice.type('unsaved')
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    await runOp(site, 'a', restore())
    await site.advance(5000)

    expect([site.stored(), site.projected(), site.storedState()?.epoch, heard.of('lock').map(({ opId }) => opId)]).toEqual(['<p>Outside</p>', '<p>Outside</p>', 1, ['op-1']])
  })

  test.each([422, 500, 'hang'] as const)('a %s at the cut unlocks on the same epoch and fails', async (fault) => {
    const { site, alice, heard } = await ready()
    alice.type('word')
    site.fault(({ request }) => request.method === 'PATCH', fault)
    const request = await startOp(site, 'a', restore())
    await site.advance(12_000)

    expect([request.told('go'), request.told('fail').length, heard.of('unlock').map(({ epochs }) => Object.values(epochs)), [...new Set(alice.inbox.map(({ type }) => type))]]).toEqual([[], 1, [[0]], ['lock', 'unlock']])
  })

  test('a 422 at the cut is reported once', async () => {
    const failed: number[] = []
    const { site, alice } = await ready({ hooks: () => ({ failed: (_iri, status) => failed.push(status) }) })
    alice.type('word')
    site.fault(({ request }) => request.method === 'PATCH', 422)
    await startOp(site, 'a', restore())
    await site.advance(5000)

    expect(failed).toEqual([422])
  })

  test('after a failed save, the cut saves again, and the op runs only if it lands', async () => {
    const { site, alice } = await ready()
    site.fault(({ request }) => request.method === 'PATCH', 503)
    alice.type('word')
    await site.advance(1000)
    const failedFirst = site.stored()
    const request = await startOp(site, 'a', restore())
    const answer = await untilGo(site, request)
    site.fault(({ request: sent }) => sent.method === 'PATCH', 503)
    alice.type('more')
    const second = await startOp(site, 'a', restore(), 'op-2', 'admin-2')
    await site.advance(1000)
    request.send({ type: 'done', opId: request.opId, ok: true })
    const secondAnswer = await untilGo(site, second)

    expect([failedFirst, answer, writes(site).at(-1)?.response?.status, secondAnswer, site.stored()]).toEqual(['<p>Start</p>', 'go', 503, 'fail', '<p>Start word</p>'])
  })
})

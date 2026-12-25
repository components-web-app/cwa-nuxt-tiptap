import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from '../../co-editing/own-changes'
import { createOwnerSite } from '../../../../test/utils/owner-site'
import type { Window } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, restore, startOp, untilGo } from '../../../../test/utils/owner-ops'

async function ready() {
  const site = await createOwnerSite({ live: { html: '<p>alpha beta</p>', version: 1 } })
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  const bob = answersLocks(await site.open('b', 'bob'))
  await site.advance(1000)
  return { site, alice, bob, heard: heardOn(site) }
}

const unlocks = (window: Window) => window.inbox.flatMap(message => message.type === 'unlock' ? [message] : [])

describe('a refused typist goes through the lock pipeline', () => {
  test('a refused typist\'s unsaved words are removed by a refuse op, never directly in the live room', async () => {
    const { site, alice, bob, heard } = await ready()
    bob.type('bad')
    await site.advance(100)
    bob.refuse()
    await site.settle()
    const live = site.texts.toHtml(site.server('b').rooms.doc(bob.room))
    await site.advance(5000)

    expect([live, heard.of('lock').length > 0, site.stored(), site.projected(), unlocks(alice).map(({ epoch, notice }) => [epoch, notice])]).toEqual(['<p>alpha beta bad</p>', true, '<p>alpha beta</p>', '<p>alpha beta</p>', [[1, 'Edit access removed']]])
  })

  test('a live version the op cannot read after its work is never taken as gone: nobody is ended', async () => {
    const { site, alice, bob } = await ready()
    bob.type('bad')
    await site.advance(100)
    site.fault(({ request, url }) => request.method === 'GET' && url.includes('/component/'), 500, 50)
    bob.refuse()
    await site.advance(5000)

    expect(alice.inbox.filter(({ type }) => type === 'ended')).toEqual([])
  })

  test('the refuse op\'s cut is never saved with anyone\'s cookie', async () => {
    const { site, alice, bob } = await ready()
    alice.type('good')
    bob.type('bad')
    await site.advance(100)
    const from = site.writes().length
    bob.refuse()
    await site.advance(5000)
    const written = site.writes().slice(from).map(({ request }) => JSON.stringify(request.body))

    expect([written.some(body => body.includes('bad')), site.stored()]).toEqual([false, '<p>alpha beta good</p>'])
  })

  test('another person\'s words typed inside the refused person\'s new paragraph are removed, and that person gets the conflict message', async () => {
    const { site, alice, bob } = await ready()
    await site.advance(3000)
    site.texts.replace(bob.doc, '<p>alpha beta</p><p>new</p>')
    await site.advance(100)
    const mine = ownChanges(alice.doc, () => false)
    alice.type('inside')
    await site.advance(100)
    bob.refuse()
    await site.advance(5000)
    const [unlock] = unlocks(alice)

    expect([site.stored(), site.projected(), unlock?.epoch, unlock && mine.pastBase(unlock.base, unlock.prior)]).toEqual(['<p>alpha beta</p>', '<p>alpha beta</p>', 1, true])
  })

  test('Keep mine after a refuse op puts back that person\'s whole version', async () => {
    const { site, alice, bob } = await ready()
    await site.advance(3000)
    site.texts.replace(bob.doc, '<p>alpha beta</p><p>new</p>')
    await site.advance(100)
    alice.type('inside')
    await site.advance(100)
    const kept = Y.encodeStateAsUpdate(alice.doc)
    bob.refuse()
    await site.advance(5000)
    const carol = answersLocks(await site.open('a', 'alice', { epoch: 1 }))
    await site.advance(1000)
    carol.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: carol.room, update: kept } })
    await site.advance(5000)

    expect(site.stored()).toBe('<p>alpha beta</p><p>new inside</p>')
  })

  test('another person\'s words outside the refused changes are saved with their own cookie and kept', async () => {
    const { site, alice, bob } = await ready()
    await site.advance(3000)
    const mine = ownChanges(alice.doc, () => false)
    alice.type('good')
    bob.type('bad')
    await site.advance(100)
    const from = site.writes().length
    bob.refuse()
    await site.advance(5000)
    const cookies = site.writes().slice(from).filter(({ request }) => 'html' in (request.body as object)).map(({ request }) => request.headers.cookie)
    const [unlock] = unlocks(alice)

    expect([site.stored(), cookies, unlock?.epoch, unlock && mine.pastBase(unlock.base)]).toEqual(['<p>alpha beta good</p>', ['alice'], 1, false])
  })

  test('with no other claimed cookie open, nothing is written and the seed comes from the last landed save', async () => {
    const { site, bob } = await ready()
    await site.advance(3000)
    bob.type('bad')
    await site.advance(100)
    const from = site.writes().length
    bob.refuse()
    await site.advance(5000)

    expect([site.writes().slice(from).length, site.stored(), site.projected(), site.storedState()?.epoch]).toEqual([1, '<p>alpha beta</p>', '<p>alpha beta</p>', 1])
  })

  test('a refused person with no unsaved changes gives a same-epoch unlock with no notice', async () => {
    const { site, alice, bob } = await ready()
    bob.refuse()
    await site.advance(5000)

    expect(unlocks(alice).map(({ epoch, notice }) => [epoch, notice])).toEqual([[0, undefined]])
  })

  test('two refusals while one is queued fold into one op', async () => {
    const { site, alice, bob, heard } = await ready()
    const carol = answersLocks(await site.open('b', 'carol'))
    const request = await startOp(site, 'a', restore())
    await untilGo(site, request)
    bob.type('bad')
    carol.type('worse')
    alice.type('good')
    await site.advance(100)
    bob.refuse()
    carol.refuse()
    await site.advance(100)
    request.send({ type: 'done', opId: 'op-1', ok: false })
    await site.advance(8000)

    expect([new Set(heard.of('lock').map(({ opId }) => opId)).size, site.projected(), unlocks(alice).at(-1)?.notice]).toEqual([2, '<p>alpha beta good</p>', 'Edit access removed'])
  })

  test('a refusal is sent again to a new owner only until its op has moved the room', async () => {
    const site = await createOwnerSite({ servers: ['a', 'b', 'c'], live: { html: '<p>alpha beta</p>', version: 1 } })
    answersLocks(await site.open('a', 'carol'))
    await site.advance(1000)
    const alice = answersLocks(await site.open('b', 'alice'))
    const bob = answersLocks(await site.open('b', 'bob'))
    await site.advance(1000)
    const heard = heardOn(site)
    bob.type('bad')
    await site.advance(100)
    bob.refuse()
    await site.advance(5000)
    await site.crash('a')
    await site.advance(30_000)

    expect([heard.of('refused').length, unlocks(alice).length]).toEqual([1, 1])
  })

  test('a write refused 401 or 403 for a claimed cookie queues a refuse op, and the person is sent away', async () => {
    const { site, alice, bob, heard } = await ready()
    alice.close()
    await site.advance(3000)
    site.fault(({ request }) => request.headers.cookie === 'bob' && request.method === 'PATCH', 403)
    bob.type('bad')
    await site.advance(8000)

    expect([heard.of('lock').some(({ opId }) => opId.startsWith('refuse ')), site.projected(), site.stored(), bob.cut]).toEqual([true, '<p>alpha beta</p>', '<p>alpha beta</p>', true])
  })

  test('a refusal naming a room an op has since moved never brings that room\'s text into the new one', async () => {
    const { site, alice, bob, heard } = await ready()
    await site.advance(3000)
    const request = await startOp(site, 'a', restore())
    await untilGo(site, request)
    bob.type('bad')
    site.texts.replace(bob.doc, '<p>alpha</p>')
    await site.advance(100)
    bob.refuse()
    site.api.live = { html: '<p>Earlier</p>', version: site.api.live.version + 1 }
    request.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(8000)

    expect([site.projected(), site.stored(), new Set(heard.of('lock').map(({ opId }) => opId)).size, unlocks(alice).length]).toEqual(['<p>Earlier</p>', '<p>Earlier</p>', 1, 1])
  })
})

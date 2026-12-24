import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createOwnerSite } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, deleteDraft, DRAFT, heardOn, publish, restore, runOp, startOp, untilGo } from '../../../../test/utils/owner-ops'

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

const drafted = { publishable: true, draft: { iri: DRAFT, html: '<p>Draft</p>', version: 1 } }
const restoreTo = (site: OwnerSite, html: string) => () => {
  site.api.live = { html, version: site.api.live.version + 1 }
}

describe('work', () => {
  test.each([['publish', publish()], ['delete', deleteDraft()], ['restore', restore()]] as const)('a %s sends `go`, then waits at most 30 s for `done`', async (_kind, op) => {
    const { site, heard } = await ready(drafted)
    const request = await startOp(site, 'b', op)
    const answer = await untilGo(site, request)
    await site.advance(29_000)
    const during = heard.of('unlock').length
    await site.advance(1500)

    expect([answer, during, heard.of('unlock').length]).toEqual(['go', 0, 1])
  })

  test('an owner past its 10 s renewal never sends `go`', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    bob.heard = message => message.type === 'lock' && site.clock.after(1000, () => bob.send({ type: 'locked', opId: message.opId }))
    const request = await startOp(site, 'b', restore())
    site.clock.pause('a')
    site.redis.messages.hold()
    for (let at = 0; at < 11_000; at += 500) {
      site.redis.messages.deliver(({ to }) => !to.startsWith('a:') && to !== 'rooms:a')
      await site.advance(500)
    }
    await site.clock.resume('a')
    site.redis.messages.release()
    await site.advance(5000)

    expect([heard.of('go'), request.told('go')]).toEqual([[], []])
  })

  test('after the work, components still at the cut save\'s version unlock on the same epoch, with no notice', async () => {
    const { site, alice, heard } = await ready()
    alice.type('word')
    await runOp(site, 'b', restore())

    expect([heard.of('unlock').map(({ epochs, notice }) => [Object.values(epochs), notice]), site.storedState()?.epoch, site.stored()]).toEqual([[[[0], undefined]], 0, '<p>Start word</p>'])
  })

  test('after the work, a component that moved is seeded from what the API holds', async () => {
    const { site, alice, heard } = await ready()
    alice.type('word')
    await runOp(site, 'b', restore(), restoreTo(site, '<p>Earlier</p>'))

    expect([heard.of('unlock').map(({ epochs }) => Object.values(epochs)), site.storedState()?.epoch, site.projected(), site.api.state?.forVersion === site.api.live.version]).toEqual([[[1]], 1, '<p>Earlier</p>', true])
  })

  test.each([false, true])('`done(false)` follows the same rule, when the action landed: %s', async (landed) => {
    const { site, heard } = await ready()
    const request = await runOp(site, 'b', restore(), landed ? restoreTo(site, '<p>Earlier</p>') : () => {}, { ok: false })

    expect([heard.of('unlock').map(({ epochs }) => Object.values(epochs)), site.projected(), request.told('go').length]).toEqual([[[landed ? 1 : 0]], landed ? '<p>Earlier</p>' : '<p>Start</p>', 1])
  })

  test.each([false, true])('no `done` within 30 s follows the same rule, when the action landed: %s', async (landed) => {
    const { site, heard } = await ready()
    const request = await startOp(site, 'b', restore())
    await untilGo(site, request)
    landed && restoreTo(site, '<p>Earlier</p>')()
    await site.advance(31_000)

    expect([heard.of('unlock').map(({ epochs }) => Object.values(epochs)), site.projected()]).toEqual([[[landed ? 1 : 0]], landed ? '<p>Earlier</p>' : '<p>Start</p>'])
  })

  test('the admin\'s socket closing during `next()` keeps the lock until `done` or 30 s', async () => {
    const { site, heard } = await ready({ servers: ['a', 'b', 'c'] })
    const admin = answersLocks(await site.open('b', 'admin'))
    admin.send({ type: 'start', opId: 'op-1', op: restore() })
    await site.advance(2000)
    const told = admin.inbox.map(({ type }) => type)
    admin.close()
    await site.advance(20_000)
    const during = heard.of('unlock').length
    const again = await site.request('c', 'admin')
    restoreTo(site, '<p>Earlier</p>')()
    again.send({ type: 'done', opId: 'op-1', ok: true })
    await site.advance(1000)

    expect([told, during, heard.of('unlock').map(({ epochs }) => Object.values(epochs))]).toEqual([['lock', 'go'], 0, [[1]]])
  })

  test('`done` is taken from the same admin on any connection or request, and from nobody else', async () => {
    const { site, heard } = await ready({ servers: ['a', 'b', 'c'] })
    const request = await startOp(site, 'b', restore())
    await untilGo(site, request)
    const stranger = await site.request('c', 'someone')
    stranger.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(2000)
    const afterStranger = heard.of('unlock').length
    const same = await site.request('c', 'admin')
    same.send({ type: 'done', opId: request.opId, ok: true })
    await site.advance(1000)

    expect([afterStranger, heard.of('unlock').length]).toEqual([0, 1])
  })

  test('keep writes the person\'s HTML with their own cookie, through their relay', async () => {
    const { site, heard } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    const mine = new Y.Doc()
    site.texts.replace(mine, '<p>Mine</p>')
    const from = site.writes().length
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: bob.room, update: Y.encodeStateAsUpdate(mine) } })
    await site.advance(3000)
    const write = site.writes().slice(from).find(({ request }) => request.body && 'html' in (request.body as object))

    expect([write?.server, write?.request.headers.cookie, write?.request.headers['x-cwa-background'], site.stored(), site.projected(), heard.of('unlock').map(({ epochs }) => Object.values(epochs))]).toEqual(['b', 'bob', undefined, '<p>Mine</p>', '<p>Mine</p>', [[1]]])
  })

  test.each([['an outside write', 412], ['a 500', 500]] as const)('a keep whose own write meets %s fails, and keeps nothing', async (_name, status) => {
    const { site, alice } = await ready()
    const bob = answersLocks(await site.open('b', 'bob'))
    const mine = new Y.Doc()
    site.texts.replace(mine, '<p>Mine</p>')
    site.fault(({ request }) => {
      const keeping = request.headers.cookie === 'bob' && !!request.body && 'html' in (request.body as object)
      keeping && status === 412 && (site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 })
      return keeping && status === 500
    }, 500)
    bob.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: bob.room, update: Y.encodeStateAsUpdate(mine) } })
    await site.advance(8000)

    const html = status === 412 ? '<p>Outside</p>' : '<p>Start</p>'

    const notices = alice.inbox.flatMap(message => message.type === 'unlock' && message.notice ? [message.notice] : [])

    expect([bob.inbox.filter(({ type }) => type === 'fail').length, site.stored(), site.projected(), notices]).toEqual([1, html, html, status === 412 ? ['Changed outside the editor'] : []])
  })

  test('an outside op sends nothing to the API between its lock and its seed', async () => {
    const { site, alice } = await ready()
    const marks: Record<string, number> = {}
    alice.heard = (message) => {
      marks[message.type] = site.writes().length
      message.type === 'lock' && alice.send({ type: 'locked', opId: message.opId })
    }
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    alice.type('word')
    await site.advance(6000)
    const during = site.writes().slice(marks.lock, marks.unlock).map(({ request }) => Object.keys(request.body as object).sort())

    expect([during, site.stored(), site.projected()]).toEqual([[['forVersion', 'htmlHash', 'state']], '<p>Outside</p>', '<p>Outside</p>'])
  })
})

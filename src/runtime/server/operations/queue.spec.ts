import { describe, expect, test } from 'vitest'
import { createQueue } from './queue'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { createOwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, restore, startOp, untilGo } from '../../../../test/utils/owner-ops'

function queued() {
  const clock = createFakeClock(createFakeRedis())
  const queue = createQueue(clock)
  const log: string[] = []
  const job = (id: string, ms: number) => ({
    id,
    run: () => new Promise<void>((resolve) => {
      log.push(`start ${id}`)
      clock.after(ms, () => {
        log.push(`end ${id}`)
        resolve()
      })
    }),
    fail: (reason: string) => log.push(`fail ${id} ${reason}`),
  })
  return { clock, queue, log, job }
}

async function ready() {
  const site = await createOwnerSite()
  const alice = answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, alice, heard: heardOn(site) }
}

describe('the queue and the entry', () => {
  test('the owner runs ops one at a time, first in, first out', async () => {
    const { clock, queue, log, job } = queued()
    queue.open()
    queue.add(job('one', 3000))
    queue.add(job('two', 1000))
    queue.add(job('three', 1000))
    await clock.advance(10_000)

    expect(log).toEqual(['start one', 'end one', 'start two', 'end two', 'start three', 'end three'])
  })

  test('an op waiting more than 12 s fails, inside the wrapper\'s 15 s', async () => {
    const { clock, queue, log, job } = queued()
    queue.open()
    queue.add(job('long', 13_000))
    queue.add(job('waiting', 1000))
    await clock.advance(11_900)
    const before = [...log]
    await clock.advance(200)

    expect([before, log.slice(before.length)]).toEqual([['start long'], ['fail waiting busy']])
  })

  test('a `start` reaching a relay is passed to the owner over the op channel', async () => {
    const { site, heard } = await ready()
    const request = await startOp(site, 'b', restore())

    expect([heard.of('start').map(({ server, conn, opId, op }) => [server, conn, opId, op.kind]), heard.of('lock').map(({ opId }) => opId), await untilGo(site, request)]).toEqual([[['b', request.id, 'op-1', 'restore']], ['op-1'], 'go'])
  })

  test('a `start` with no owner makes its server take the lease and run it', async () => {
    const site = await createOwnerSite()
    const before = await site.lease()
    const request = await startOp(site, 'b', restore())

    expect([before, await untilGo(site, request), site.owners()]).toEqual([null, 'go', ['b']])
  })

  test('a `start` whose request closes before `go` is aborted', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    bob.heard = message => message.type === 'lock' && site.clock.after(1000, () => bob.send({ type: 'locked', opId: message.opId }))
    const request = await startOp(site, 'b', restore())
    request.close()
    await site.advance(3000)

    expect([heard.of('go'), heard.of('unlock').map(({ epochs }) => epochs), site.storedState()?.epoch, bob.inbox.map(({ type }) => type)]).toEqual([[], [{ [bob.room]: 0 }], 0, ['lock', 'unlock']])
  })

  test('a `start` without the admin\'s confirmed cookie is refused', async () => {
    const { site, heard } = await ready()
    site.allowed = async () => false
    const request = await startOp(site, 'b', restore())
    const viewer = await site.open('b', 'viewer', { canWrite: false })
    viewer.send({ type: 'start', opId: 'op-2', op: restore() })
    await site.advance(3000)

    expect([heard.of('start'), heard.of('lock'), request.told('fail'), viewer.inbox]).toEqual([[], [], [{ type: 'fail', opId: 'op-1', reason: 'refused' }], [{ type: 'fail', opId: 'op-2', reason: 'refused' }]])
  })

  test('a `start` whose connection closes during its access check runs nothing', async () => {
    const { site, heard } = await ready()
    let answer = (_allowed: boolean) => {}
    site.allowed = () => new Promise(resolve => answer = resolve)
    const request = await startOp(site, 'b', restore())
    request.close()
    answer(true)
    await site.advance(3000)

    expect([heard.of('start'), heard.of('lock'), request.inbox]).toEqual([[], [], []])
  })

  test('a closing window\'s flush, `start`, `locked` or `done` is dropped quietly', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    site.fault(({ server }) => server === 'b', 'hang')
    bob.type('unsaved')
    bob.close()
    bob.send({ type: 'start', opId: 'op-1', op: restore() })
    bob.send({ type: 'locked', opId: 'op-1' })
    bob.send({ type: 'done', opId: 'op-1', ok: true })
    bob.send({ type: 'resync', room: bob.room })
    await site.advance(3000)

    expect([heard.filter(({ type }) => ['start', 'reply', 'done', 'lock'].includes(type)), bob.inbox]).toEqual([[], []])
  })
})

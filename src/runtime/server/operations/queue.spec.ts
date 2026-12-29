import { describe, expect, test } from 'vitest'
import { createQueue } from './queue'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'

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

describe('the queue', () => {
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

  test('a job nobody waits on never fails busy', async () => {
    const { clock, queue, log, job } = queued()
    queue.open()
    queue.add(job('long', 30_000))
    queue.add({ ...job('patient', 1000), patient: true })
    await clock.advance(32_000)

    expect(log).toEqual(['start long', 'end long', 'start patient', 'end patient'])
  })

  test('urgent jobs go ahead of every job waiting, in the order they came, and a job put first waits behind them', async () => {
    const { clock, queue, log, job } = queued()
    queue.open()
    queue.add(job('running', 1000))
    queue.add(job('waiting', 1000))
    queue.add({ ...job('urgent 1', 1000), urgent: true })
    queue.add(job('first', 1000), true)
    queue.add({ ...job('urgent 2', 1000), urgent: true })
    await clock.advance(10_000)

    expect(log.filter(entry => entry.startsWith('start'))).toEqual(['start running', 'start urgent 1', 'start urgent 2', 'start first', 'start waiting'])
  })
})

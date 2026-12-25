import { describe, expect, test } from 'vitest'
import { createOwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, restore, runOp } from '../../../../test/utils/owner-ops'

describe('the log', () => {
  test('the lease, fence, lock, cut, save, seed, unlock, abort and stand-down are logged, never text or cookies', async () => {
    const lines: [string, Record<string, unknown>][] = []
    const site = await createOwnerSite({ hooks: () => ({ log: (event, fields = {}) => lines.push([event, fields]) }) })
    const alice = answersLocks(await site.open('a', 'secret-cookie'))
    await site.advance(1000)
    alice.type('private')
    await runOp(site, 'b', restore(), () => {
      site.api.live = { html: '<p>Hidden words</p>', version: site.api.live.version + 1 }
    })
    const again = answersLocks(await site.open('a', 'secret-cookie'))
    site.fault(({ request }) => request.method === 'PATCH', 422)
    again.type('more')
    await runOp(site, 'b', restore(), () => {}, { opId: 'op-2' })
    site.clock.pause('a')
    site.redis.messages.hold()
    await site.advance(16_000)
    await site.clock.resume('a')
    const text = JSON.stringify(lines)

    expect([[...new Set(lines.map(([event]) => event))].sort(), /private|Hidden|more|secret|cookie|Start/.test(text)]).toEqual([['abort', 'cut', 'fence', 'lease', 'lock', 'saved', 'seed', 'stand-down', 'unlock'], false])
  })

  test('every lock logged has its unlock logged, also one on the same epoch', async () => {
    const lines: [string, Record<string, unknown>][] = []
    const site = await createOwnerSite({ hooks: () => ({ log: (event, fields = {}) => lines.push([event, fields]) }) })
    answersLocks(await site.open('a', 'alice'))
    await site.advance(1000)
    await runOp(site, 'b', restore())
    const of = (event: string) => lines.filter(([name]) => name === event).map(([, fields]) => fields.op)

    expect([of('lock'), of('unlock')]).toEqual([['op-1'], ['op-1']])
  })
})

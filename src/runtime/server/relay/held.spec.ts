import { describe, expect, test, vi } from 'vitest'
import { encodeMessage } from '../../co-editing/protocol'
import { createLoneRedis } from '../linking/lone-redis'
import { holdText } from './held'
import type { HeldDeps } from './held'

describe('a text a relay holds', () => {
  test('an op heard while it is still subscribing is taken, never thrown', async () => {
    const claims = vi.fn()
    const deps: HeldDeps = {
      server: 'a',
      clock: { now: () => 0, after: () => () => {} },
      redis: createLoneRedis().redis,
      bus: { publish: async () => true, listen: async (_channel, heard) => {
        heard(encodeMessage('op', { type: 'owner', term: 3, server: 'b' }))
        return () => {}
      } },
      tell: vi.fn(),
      flush: async () => {},
      conn: () => undefined,
      publish: vi.fn(),
      close: vi.fn(),
      endLineage: vi.fn(),
      claims,
      saved: vi.fn(),
      own: vi.fn(),
      lost: vi.fn(),
      unlocked: vi.fn(),
    }

    const held = await holdText({ site: 'example.com', iri: '/c/1', field: 'html' }, deps)

    expect([held.highest, claims.mock.calls.length]).toEqual([3, 1])
    held.stop()
  })
})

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
      bus: { publish: async () => true, onGap: () => () => {}, listen: async (_channel, heard) => {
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
      based: vi.fn(),
      own: vi.fn(),
      lost: vi.fn(),
      unlocked: vi.fn(),
      barred: vi.fn(),
    }

    const held = await holdText({ site: 'example.com', iri: '/c/1', field: 'html' }, deps)

    expect([held.highest, claims.mock.calls.length]).toEqual([3, 1])
    held.stop()
  })

  test('the owner naming a lower gen for a room ends that room\'s windows with it, and a window joining that room later is told it', async () => {
    let hear: (raw: string) => void = () => {}
    const room = (gen: number) => `example.com/c/1#html@${gen}`
    const endLineage = vi.fn()
    const deps: HeldDeps = {
      server: 'a',
      clock: { now: () => 0, after: () => () => {} },
      redis: createLoneRedis().redis,
      bus: { publish: async () => true, onGap: () => () => {}, listen: async (_channel, heard) => {
        hear = heard as (raw: string) => void
        return () => {}
      } },
      tell: vi.fn(),
      flush: async () => {},
      conn: id => ({ id, room: room(id === 'w5' ? 5 : 2), open: true, doc: {} }) as never,
      publish: vi.fn(),
      close: vi.fn(),
      endLineage,
      claims: vi.fn(),
      saved: vi.fn(),
      based: vi.fn(),
      own: vi.fn(),
      lost: vi.fn(),
      unlocked: vi.fn(),
      barred: vi.fn(),
    }
    const held = await holdText({ site: 'example.com', iri: '/c/1', field: 'html' }, deps)
    held.conns.add('w5')
    held.conns.add('w2')

    hear(encodeMessage('op', { type: 'lineage', room: room(5), gen: 2, term: 1 }) as unknown as string)

    expect([endLineage.mock.calls, held.lineage.awayFrom(room(5))]).toEqual([[['w5', 2]], 2])
    held.stop()
  })

  test('an unlock whose passing on throws never stops the messages heard after it', async () => {
    let hear: (raw: string) => void = () => {}
    const claims = vi.fn()
    const deps: HeldDeps = {
      server: 'a',
      clock: { now: () => 0, after: () => () => {} },
      redis: createLoneRedis().redis,
      bus: { publish: async () => true, onGap: () => () => {}, listen: async (_channel, heard) => {
        hear = heard as (raw: string) => void
        return () => {}
      } },
      tell: () => {
        throw new Error('socket gone')
      },
      flush: async () => {},
      conn: id => ({ id, room: 'example.com/c/1#html@0', open: true }) as never,
      publish: vi.fn(),
      close: vi.fn(),
      endLineage: vi.fn(),
      claims,
      saved: vi.fn(),
      based: vi.fn(),
      own: vi.fn(),
      lost: vi.fn(),
      unlocked: vi.fn(),
      barred: vi.fn(),
    }
    const held = await holdText({ site: 'example.com', iri: '/c/1', field: 'html' }, deps)
    held.conns.add('w1')
    const empty = new Uint8Array([0, 0])

    hear(encodeMessage('op', { type: 'unlock', opId: 'op-1', room: 'example.com/c/1#html@0', ops: 1, changed: true, sv: new Uint8Array([0]), edit: empty, base: empty, takeOut: empty, prior: empty, term: 1 }) as unknown as string)
    hear(encodeMessage('op', { type: 'owner', term: 3, server: 'b' }) as unknown as string)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([held.highest, claims.mock.calls.length]).toEqual([3, 1])
    held.stop()
  })
})

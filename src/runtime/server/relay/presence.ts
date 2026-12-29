// One relay's presence on a text: which of its windows are in which room, written to Redis for 10 s and renewed every 5, and none written at once when its last window goes, told to the owner with each window's typing claim again, the lease taken whenever it is found free, at each renewal or when asked, and Redis counted lost when the write fails.
import type { Messages } from '../../co-editing/protocol'
import { RENEW_MS } from '../owner/lease'
import type { namesOf } from '../owner/names'
import type { Clock, Redis } from '../owner/ports'

export const PRESENCE_MS = 10_000

type Here = Omit<Extract<Messages['op'], { type: 'here' }>, 'term'>

export function createPresence({ server, clock, redis, names, open, send, reclaim, own, lost }: {
  server: string
  clock: Clock
  redis: Redis
  names: ReturnType<typeof namesOf>
  open: () => Record<string, string>
  send: (message: Here) => void
  reclaim: () => void
  own: () => void
  lost: () => void
}) {
  let renewal: (() => void) | undefined
  let stopped = false

  async function renew() {
    renewal?.()
    renewal = undefined
    const conns = open()
    if (stopped || !Object.keys(conns).length) {
      stopped || redis.set(names.here(server), '{}', 'PX', PRESENCE_MS).catch(() => null)
      stopped || send({ type: 'here', server, conns: {} })
      return
    }
    renewal = clock.after(RENEW_MS, renew)
    if (!await redis.set(names.here(server), JSON.stringify(conns), 'PX', PRESENCE_MS).then(() => true, () => false)) {
      lost()
      return
    }
    send({ type: 'here', server, conns })
    reclaim()
    await takeIfFree()
  }

  async function takeIfFree() {
    const owner = await redis.get(names.lease).catch(() => undefined)
    owner === null && !stopped && Object.keys(open()).length && own()
  }

  return {
    renew,
    takeIfFree,
    stop() {
      stopped = true
      renewal?.()
      renewal = undefined
    },
  }
}

// Stands in for Redis between the servers of a test asking each other for what they hold of a text.
import type { Bus } from '../../src/runtime/server/linking/peer-catch-up'

export function hub() {
  const subscribed = new Map<string, Set<(channel: string, message: string) => void>>()
  const sent: string[] = []
  const busFor = (delay = 0, down = false): Bus => ({
    async publish(channel, message) {
      if (down) {
        throw new Error('Connection is closed.')
      }
      sent.push(channel)
      subscribed.get(channel)?.forEach(handler => setTimeout(() => handler(channel, message), delay))
    },
    async listen(handler, channels) {
      channels.forEach(channel => subscribed.set(channel, (subscribed.get(channel) ?? new Set()).add(handler)))
    },
    async subscribers(channel) {
      if (down) {
        throw new Error('Connection is closed.')
      }
      return subscribed.get(channel)?.size ?? 0
    },
  })
  return { busFor, sent }
}

export function lossyHub() {
  const subscribed = new Map<string, Map<string, (channel: string, message: string) => void>>()
  const losing = new Map<string, number>()
  const cut = new Set<string>()
  const sent: { from: string, channel: string, message: string }[] = []
  const busFor = (id: string): Bus => ({
    async publish(channel, message) {
      const lost = losing.get(id) ?? 0
      lost && losing.set(id, lost - 1)
      if (cut.has(`${id} >`) || lost) {
        return
      }
      sent.push({ from: id, channel, message })
      subscribed.get(channel)?.forEach((handler, to) => cut.has(`${id} > ${to}`) || queueMicrotask(() => handler(channel, message)))
    },
    async listen(handler, channels) {
      channels.forEach(channel => subscribed.set(channel, (subscribed.get(channel) ?? new Map()).set(id, handler)))
    },
    async subscribers(channel) {
      return subscribed.get(channel)?.size ?? 0
    },
  })
  return {
    busFor,
    sent,
    lose: (from: string, count: number) => losing.set(from, count),
    cut: (from: string, to?: string) => cut.add(to ? `${from} > ${to}` : `${from} >`),
    mend: (from: string, to?: string) => cut.delete(to ? `${from} > ${to}` : `${from} >`),
  }
}

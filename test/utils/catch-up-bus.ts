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

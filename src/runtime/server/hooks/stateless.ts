// Hands each co-editing message a window sends to the relay as that window's, and answers its flush with the stored item once a save holds its typing.
import type { onStatelessPayload } from '@hocuspocus/server'
import { decodeMessage } from '../../co-editing/protocol'
import type { Relay } from '../relay/relay'
import { isPerson } from './sessions'

function readFlush(payload: string) {
  try {
    const { flush } = JSON.parse(payload) as { flush?: unknown }
    return typeof flush === 'string' ? flush : undefined
  }
  catch {
    return undefined
  }
}

export function createStateless({ siteOf }: { siteOf: (site: string) => Promise<{ relay: Relay }> }) {
  return async function onStateless({ payload, connection }: Pick<onStatelessPayload, 'payload' | 'connection'>) {
    const person = connection.context
    if (!isPerson(person) || !person.id) {
      return
    }
    const { relay } = await siteOf(person.site)
    const message = decodeMessage('fromWindow', payload)
    if (message) {
      relay.heard(person.id, message)
      return
    }
    const flush = readFlush(payload)
    if (flush) {
      const saved = await relay.flush(person.id)
      connection.sendStateless(JSON.stringify(saved ? { flushed: flush, saved } : { flushed: flush, failed: 0 }))
    }
  }
}

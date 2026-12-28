// Puts each co-editing message and flush a window sends into its session's inbox, the flush with its answer: the stored item once a save holds its typing.
import type { onStatelessPayload } from '@hocuspocus/server'
import { decodeMessage } from '../../co-editing/protocol'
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

export function createStateless() {
  return async function onStateless({ payload, connection }: Pick<onStatelessPayload, 'payload' | 'connection'>) {
    const person = connection.context
    if (!isPerson(person)) {
      return
    }
    const message = decodeMessage('fromWindow', payload)
    if (message) {
      person.inbox?.put({ message })
      return
    }
    const flush = readFlush(payload)
    flush && person.inbox?.put({ flushed: saved => connection.sendStateless(JSON.stringify(saved ? { flushed: flush, saved } : { flushed: flush, failed: 0 })) })
  }
}

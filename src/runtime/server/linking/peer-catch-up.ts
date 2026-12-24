// Asks the site's other servers, through Redis, for what they hold of a text and which windows they hold it for before a change from outside is applied to it, and waits for every answer or 2 s; tells its own text when it answered another's.
import * as Y from 'yjs'
import type { Document } from '@hocuspocus/server'

export const REQUESTS = 'cwa-catch-up'
export const CATCH_UP_MS = 2000

export interface Bus {
  publish: (channel: string, message: string) => Promise<unknown>
  listen: (handler: (channel: string, message: string) => void, channels: string[]) => Promise<unknown>
  subscribers: (channel: string) => Promise<number>
  ready?: (listener: () => void) => void
}

const repliesTo = (id: string) => `${REQUESTS}:${id}`
const encoded = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const decoded = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

export function createCatchUp(bus: Bus, id: string, docOf: (name: string) => Document | undefined, origin: unknown, wait = CATCH_UP_MS, answered: (name: string) => void = () => {}) {
  const waiting = new Map<string, { doc: Y.Doc, windows: Set<number>, left: number, done: () => void }>()
  let asked = 0

  function heard(channel: string, message: string) {
    const data = JSON.parse(message) as { from?: string, nonce: string, name?: string, vector?: string, update?: string, windows?: number[] }
    if (channel === REQUESTS) {
      const doc = data.from === id ? undefined : docOf(data.name!)
      doc && answered(data.name!)
      data.from !== id && bus.publish(repliesTo(data.from!), JSON.stringify({ nonce: data.nonce, update: doc ? encoded(Y.encodeStateAsUpdate(doc, decoded(data.vector!))) : '', windows: doc ? [...doc.awareness.getStates().keys()] : [] })).catch(() => {})
      return
    }
    const question = waiting.get(data.nonce)
    data.update && question && Y.applyUpdate(question.doc, decoded(data.update), origin)
    question && data.windows?.forEach(window => question.windows.add(window))
    question && !--question.left && question.done()
  }

  const listening = bus.listen((channel, message) => {
    try {
      heard(channel, message)
    }
    catch {
      return false
    }
    return true
  }, [REQUESTS, repliesTo(id)])

  return (name: string, doc: Y.Doc) => new Promise<number[]>((resolve) => {
    const nonce = `${id} ${++asked}`
    const windows = new Set<number>()
    const timer = setTimeout(() => done(), wait)
    const done = () => {
      clearTimeout(timer)
      waiting.delete(nonce)
      resolve([...windows])
    }
    ;(async () => {
      await listening
      const peers = await bus.subscribers(REQUESTS) - 1
      if (peers < 1) {
        return done()
      }
      waiting.set(nonce, { doc, windows, left: peers, done })
      await bus.publish(REQUESTS, JSON.stringify({ from: id, nonce, name, vector: encoded(Y.encodeStateVector(doc)) }))
    })().catch(done)
  })
}

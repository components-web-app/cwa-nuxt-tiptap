// Carries each shared text's records between the site's servers through Redis, catches a server up on them before it reads a text, asks the others again for what it missed, and keeps the record of saves from the newest row.
import * as Y from 'yjs'
import { CATCH_UP_MS } from './peer-catch-up'
import type { Bus } from './peer-catch-up'
import { keepNewestLedger } from '../text/records'

export const RECORDS = 'cwa-records'

interface Message { from: string, name: string, update?: string, vector?: string, nonce?: string, back?: boolean }

const encoded = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const decoded = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

export function createRecordsLink(bus: Bus, id: string, origin: unknown, wait = CATCH_UP_MS) {
  const linked = new Map<string, Y.Doc>()
  const waiting = new Map<string, { left: number, done: () => void }>()
  let asked = 0

  const send = (message: Omit<Message, 'from'>) => bus.publish(RECORDS, JSON.stringify({ from: id, ...message })).catch(() => {})
  const ask = (name: string, records: Y.Doc, more: Partial<Message> = {}) => send({ name, vector: encoded(Y.encodeStateVector(records)), ...more })

  function heard(message: string) {
    const data = JSON.parse(message) as Message
    if (data.from === id) {
      return
    }
    const records = linked.get(data.name)
    if (data.vector === undefined) {
      data.update && records && Y.applyUpdate(records, decoded(data.update), origin)
      records?.store.pendingStructs && !data.back && ask(data.name, records, { back: true })
      const question = data.nonce ? waiting.get(data.nonce) : undefined
      question && !--question.left && question.done()
      return
    }
    if (records || data.nonce) {
      send({ name: data.name, update: records ? encoded(Y.encodeStateAsUpdate(records, decoded(data.vector))) : '', nonce: data.nonce, back: true })
    }
    records && !data.back && !data.nonce && ask(data.name, records, { back: true })
  }

  const listening = bus.listen((channel, message) => {
    try {
      channel === RECORDS && heard(message)
    }
    catch {
      return false
    }
    return true
  }, [RECORDS])
  bus.ready?.(() => linked.forEach((records, name) => ask(name, records)))

  return {
    link(name: string, records: Y.Doc) {
      linked.set(name, records)
      const publish = (update: Uint8Array, by: unknown) => by !== origin && send({ name, update: encoded(update) })
      records.on('update', publish)
      const stopKeeping = keepNewestLedger(records, origin)
      return () => {
        records.off('update', publish)
        stopKeeping()
        linked.get(name) === records && linked.delete(name)
      }
    },
    catchUp: (name: string, records: Y.Doc) => new Promise<void>((resolve) => {
      const nonce = `${RECORDS} ${id} ${++asked}`
      const timer = setTimeout(() => done(), wait)
      const done = () => {
        clearTimeout(timer)
        waiting.delete(nonce)
        resolve()
      }
      ;(async () => {
        await listening
        const peers = await bus.subscribers(RECORDS) - 1
        if (peers < 1) {
          return done()
        }
        waiting.set(nonce, { left: peers, done })
        await bus.publish(RECORDS, JSON.stringify({ from: id, name, vector: encoded(Y.encodeStateVector(records)), nonce }))
      })().catch(done)
    }),
  }
}

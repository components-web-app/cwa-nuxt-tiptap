// Carries each shared text's records, and what each server is doing with it, between the site's servers through Redis, catches a server up on both before it reads a text, asks the others again for what it missed, and keeps the record of saves from the newest row.
import * as Y from 'yjs'
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { CATCH_UP_MS } from './peer-catch-up'
import type { Bus } from './peer-catch-up'
import { keepNewestLedger } from '../text/records'
import { LEAVING } from '../text/server-state'
import type { ServerStates } from '../text/server-state'

export const RECORDS = 'cwa-records'

interface Message { from: string, name: string, update?: string, vector?: string, nonce?: string, back?: boolean, awareness?: string }
interface Linked { records: Y.Doc, states: ServerStates }

const encoded = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const decoded = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))
const OWN = ['local', LEAVING]

export function createRecordsLink(bus: Bus, id: string, origin: unknown, wait = CATCH_UP_MS) {
  const linked = new Map<string, Linked>()
  const waiting = new Map<string, { left: number, done: () => void }>()
  let asked = 0

  const send = (message: Omit<Message, 'from'>) => bus.publish(RECORDS, JSON.stringify({ from: id, ...message })).catch(() => {})
  const mine = (states: ServerStates) => encoded(encodeAwarenessUpdate(states, [states.clientID]))
  const ask = (name: string, { records, states }: Linked, more: Partial<Message> = {}) => send({ name, vector: encoded(Y.encodeStateVector(records)), awareness: mine(states), ...more })

  function heard(message: string) {
    const data = JSON.parse(message) as Message
    if (data.from === id) {
      return
    }
    const text = linked.get(data.name)
    data.awareness && text && applyAwarenessUpdate(text.states, decoded(data.awareness), origin)
    if (data.vector === undefined) {
      data.update && text && Y.applyUpdate(text.records, decoded(data.update), origin)
      text?.records.store.pendingStructs && !data.back && ask(data.name, text, { back: true })
      const question = data.nonce ? waiting.get(data.nonce) : undefined
      question && !--question.left && question.done()
      return
    }
    if (text || data.nonce) {
      send({ name: data.name, update: text ? encoded(Y.encodeStateAsUpdate(text.records, decoded(data.vector))) : '', nonce: data.nonce, back: true, ...text && { awareness: mine(text.states) } })
    }
    text && !data.back && !data.nonce && ask(data.name, text, { back: true })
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
  bus.ready?.(() => linked.forEach((text, name) => ask(name, text)))

  return {
    link(name: string, records: Y.Doc, states: ServerStates) {
      linked.set(name, { records, states })
      const publish = (update: Uint8Array, by: unknown) => by !== origin && send({ name, update: encoded(update) })
      const share = (_: unknown, by: unknown) => OWN.includes(by as string) && send({ name, awareness: mine(states) })
      records.on('update', publish)
      states.on('update', share)
      const stopKeeping = keepNewestLedger(records, origin)
      return () => {
        records.off('update', publish)
        states.off('update', share)
        stopKeeping()
        linked.get(name)?.records === records && linked.delete(name)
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
        const states = linked.get(name)?.states
        await bus.publish(RECORDS, JSON.stringify({ from: id, name, vector: encoded(Y.encodeStateVector(records)), nonce, ...states && { awareness: mine(states) } }))
      })().catch(done)
    }),
  }
}

// Servers of the site's Hocuspocus on fake sockets for the join, update and awareness guards' specs, each window signed in by its token: frames written as a session-aware provider writes them, the closes each session was sent, and each server's room read back.
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { Hocuspocus } from '@hocuspocus/server'
import type { Extension } from '@hocuspocus/server'
import { createFakeRedis } from './fake-redis'
import { settled } from './fake-clock'

export const SITE = 'site.test'
export const ROOM = `${SITE}/_api/component/html_contents/1#html@0`

const AUTH = 2
const SYNC = 0
const AWARENESS = 1
const CLOSE = 7

const addressOf = (session?: string) => session ? `${ROOM}\0${session}` : ROOM

function frame(session: string | undefined, type: number, write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder()
  encoding.writeVarString(encoder, addressOf(session))
  encoding.writeVarUint(encoder, type)
  write(encoder)
  return encoding.toUint8Array(encoder)
}

export const authFrame = (session?: string, token = '') => frame(session, AUTH, (encoder) => {
  encoding.writeVarUint(encoder, 0)
  encoding.writeVarString(encoder, token)
})

export const updateFrame = (session: string | undefined, update: Uint8Array) => frame(session, SYNC, encoder => syncProtocol.writeUpdate(encoder, update))

export const stepOneFrame = (session: string | undefined, doc: Y.Doc) => frame(session, SYNC, encoder => syncProtocol.writeSyncStep1(encoder, doc))

export const stepTwoFrame = (session: string | undefined, update: Uint8Array) => frame(session, SYNC, (encoder) => {
  encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2)
  encoding.writeVarUint8Array(encoder, update)
})

export const awarenessFrame = (session: string | undefined, update: Uint8Array) => frame(session, AWARENESS, encoder => encoding.writeVarUint8Array(encoder, update))

export function typed(words: string) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, words)
  return Y.encodeStateAsUpdate(doc)
}

function readClose(data: Uint8Array) {
  const decoder = decoding.createDecoder(data)
  const address = decoding.readVarString(decoder)
  return decoding.readVarUint(decoder) === CLOSE ? { address, reason: decoding.readVarString(decoder) } : undefined
}

export async function createGuardedServers(guard: (redis: ReturnType<ReturnType<typeof createFakeRedis>['client']>) => Extension, names = ['a', 'b'], contextOf: (token: string) => object = () => ({ site: SITE })) {
  const redis = createFakeRedis()
  const servers = new Map(names.map(name => [name, new Hocuspocus({ quiet: true, extensions: [guard(redis.client(name))], onAuthenticate: async ({ token }) => contextOf(token) })]))

  return {
    redis,
    server: (name: string) => servers.get(name)!,
    text: (name: string) => servers.get(name)!.documents.get(ROOM)?.getText('t').toString() ?? '',
    doc: (name: string) => servers.get(name)!.documents.get(ROOM),
    sessions: (name: string) => servers.get(name)!.documents.get(ROOM)?.getConnections() ?? [],
    connect(name: string) {
      const sent: Uint8Array[] = []
      const socket = { readyState: 1, send: (data: Uint8Array) => void sent.push(data), close: () => void (socket.readyState = 3) }
      const client = servers.get(name)!.handleConnection(socket as never, new Request(`http://${SITE}/_cwa/collaboration`))
      return {
        async send(...frames: Uint8Array[]) {
          frames.forEach(data => client.handleMessage(data))
          await settled()
        },
        closes: (session?: string) => sent.map(readClose).filter(close => close && close.address === addressOf(session)).map(close => close!.reason),
        drop: () => client.handleClose({ code: 1006, reason: '' } as never),
      }
    },
    settle: settled,
  }
}

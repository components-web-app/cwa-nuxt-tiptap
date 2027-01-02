import WebSocket, { WebSocketServer } from 'ws'
import type { AddressInfo } from 'node:net'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import * as Y from 'yjs'
import { CollaborationServer } from '../../src/runtime/server/collaboration'
import { HtmlDocument } from '../../src/runtime/server/html/html-document'
import { ROOM_MAP, readMessage, textName } from '../../src/runtime/co-editing/protocol'
import type { RoomState, ServerMessage } from '../../src/runtime/co-editing/protocol'
import { FakeApi } from './fake-api'

export const HOST = 'site.test'
export const html = new HtmlDocument([])

export interface Window { provider: HocuspocusProvider, doc: Y.Doc, messages: ServerMessage[], closed: { code: number, reason: string }[], refused: string[], html: () => string | null, type: (text: string, at?: number) => void, room: () => RoomState, close: () => void }

export async function serverWorld(api = new FakeApi()) {
  const server = new CollaborationServer({ api: { fetchFor: api.fetchFor }, configs: [] })
  const sockets = new WebSocketServer({ port: 0 })
  sockets.on('connection', (socket, request) => {
    const connection = server.hocuspocus.handleConnection(socket as never, new Request(`http://${HOST}${request.url}`, { headers: request.headers as Record<string, string> }))
    socket.on('message', data => connection.handleMessage(new Uint8Array(data as Buffer)))
    socket.on('close', (code, reason) => connection.handleClose({ code, reason: reason.toString() } as CloseEvent))
  })
  await new Promise(resolve => sockets.once('listening', resolve))
  const url = `ws://127.0.0.1:${(sockets.address() as AddressInfo).port}`
  const windows: Window[] = []

  function windowOn(cookie: string, { iri = '/_/components/1', field = 'html', host = HOST, named = host, lineage = '' } = {}): Window {
    const headers = { cookie, host, origin: `https://${host}` }
    const WebSocketPolyfill = class extends WebSocket {
      constructor(address: string) {
        super(address, { headers })
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocketPolyfill as never, delay: 10, minDelay: 10, maxAttempts: 1 })
    const doc = new Y.Doc()
    const messages: ServerMessage[] = []
    const closed: Window['closed'] = []
    const refused: string[] = []
    const provider = new HocuspocusProvider({ websocketProvider: socket, name: textName({ host: named, iri, field }), document: doc, token: lineage, onStateless: ({ payload }) => {
      const message = readMessage(payload)
      message && messages.push(message)
    }, onClose: ({ event }) => closed.push({ code: event.code, reason: event.reason }), onAuthenticationFailed: ({ reason }) => refused.push(reason) })
    provider.attach()
    const window: Window = {
      provider,
      doc,
      messages,
      closed,
      refused,
      html: () => html.toHtml(doc),
      type: (text, at = 1) => doc.transact(() => ((doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(at - 1, text)),
      room: () => doc.getMap(ROOM_MAP).toJSON() as RoomState,
      close: () => {
        provider.destroy()
        socket.shouldConnect = false
        socket.webSocket?.readyState === WebSocket.CONNECTING ? socket.webSocket.terminate?.() : socket.destroy()
      },
    }
    windows.push(window)
    return window
  }

  async function stop() {
    windows.forEach(window => window.close())
    await server.stop()
    await new Promise(resolve => sockets.close(resolve))
  }

  return { api, server, windowOn, stop }
}

export async function until(check: () => unknown, ms = 3000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) {
      throw new Error(`Timed out waiting for ${check}`)
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

export const synced = (window: Window) => until(() => window.provider.isSynced)

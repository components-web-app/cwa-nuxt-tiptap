// The WebSocket an editor opens to share a text with the site's server.
import { defineWebSocketHandler } from 'h3'
import type { Peer } from 'crossws'
import { collaboration, linked } from './collaboration'

const connections = new WeakMap<Peer, ReturnType<typeof collaboration.handleConnection>>()

function sameSite(headers: Headers) {
  const origin = headers.get('origin')
  try {
    return !!origin && new URL(origin).host === (headers.get('x-forwarded-host') ?? headers.get('host'))
  }
  catch {
    return false
  }
}

export default defineWebSocketHandler({
  async upgrade(request) {
    if (!sameSite(request.headers as Headers)) {
      throw new Response('Forbidden', { status: 403 })
    }
    await linked
  },
  open(peer) {
    connections.set(peer, collaboration.handleConnection(peer.websocket as WebSocket, peer.request as Request))
  },
  message(peer, message) {
    connections.get(peer)?.handleMessage(message.uint8Array())
  },
  close(peer, event) {
    connections.get(peer)?.handleClose(event as CloseEvent)
  },
})

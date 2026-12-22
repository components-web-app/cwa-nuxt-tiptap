// The WebSocket an editor opens to share a text with the site's server.
import { defineWebSocketHandler } from '#imports'
import type { Peer } from 'crossws'
import type { Collaboration } from './collaboration'
import { collaborationServer } from './collaboration-server'
import { siteHost } from './access/site-host'
import { visitorAddress } from './access/visitor-address'

let collaboration: Collaboration | undefined
const connections = new WeakMap<Peer, ReturnType<Collaboration['hocuspocus']['handleConnection']>>()

function sameSite(headers: Headers) {
  const origin = headers.get('origin')
  try {
    return !!origin && new URL(origin).host === siteHost(headers)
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
    collaboration = await collaborationServer()
  },
  open(peer) {
    const request = peer.request as Request
    connections.set(peer, collaboration!.hocuspocus.handleConnection(peer.websocket as WebSocket, request, { address: visitorAddress(request, peer.remoteAddress) }))
  },
  message(peer, message) {
    connections.get(peer)?.handleMessage(message.uint8Array())
  },
  close(peer, event) {
    connections.get(peer)?.handleClose(event as CloseEvent)
  },
})

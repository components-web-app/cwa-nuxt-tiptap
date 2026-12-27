// The tab's one WebSocket to the site's server, a session-aware provider with a fresh document for each join that names its editor IDs, the joins an action may hold open, and the newest gen the tab knows for each text.
import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider'
import * as Y from 'yjs'
import { COLLABORATION_ROUTE } from './shared-text'

export function collaborationUrl(page: Pick<Location, 'protocol' | 'host'>, baseURL: string) {
  const path = `/${baseURL}/${COLLABORATION_ROUTE}`.replace(/\/{2,}/g, '/')
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${path}`
}

export interface Opened {
  text: string
  provider: HocuspocusProvider
  release: (atOnce: boolean) => void
  hold: () => () => void
}

type SocketEvent = 'status' | 'disconnect'

interface Held { text: string, provider: HocuspocusProvider, holders: number }

function createTab() {
  let socket: HocuspocusProviderWebsocket | undefined
  const opened = new Set<Held>()
  const gens = new Map<string, number>()

  function tabSocket(baseURL: string) {
    return socket ??= new HocuspocusProviderWebsocket({
      url: collaborationUrl(location, baseURL),
      delay: 1000,
      factor: 2,
      maxDelay: 30_000,
      maxAttempts: 0,
    })
  }

  function destroy(held: Held) {
    opened.delete(held)
    held.provider.destroy()
  }

  function holding(held: Held) {
    held.holders++
    let released = false
    return (atOnce: boolean) => {
      if (released) {
        return
      }
      released = true
      held.holders--
      ;(atOnce || held.holders === 0) && opened.has(held) && destroy(held)
    }
  }

  function open(text: string, room: string, baseURL: string, ids: () => Iterable<number> = () => []): Opened {
    const document = new Y.Doc()
    const provider = new HocuspocusProvider({ websocketProvider: tabSocket(baseURL), name: room, document, sessionAwareness: true, token: () => [...new Set([document.clientID, ...ids()])].join(',') })
    const held: Held = { text, provider, holders: 0 }
    opened.add(held)
    provider.attach()
    return { text, provider, release: holding(held), hold: () => holding(held).bind(undefined, false) }
  }

  return {
    open,
    connected: () => socket?.status === WebSocketStatus.Connected,
    onSocket(baseURL: string, event: SocketEvent, listener: (event: never) => void) {
      const on = tabSocket(baseURL)
      on.on(event, listener)
      return () => {
        on.off(event, listener)
      }
    },
    holdSynced(text: string) {
      const held = [...opened].reverse().find(one => one.text === text && one.provider.synced)
      if (!held) {
        return undefined
      }
      const release = holding(held)
      return { provider: held.provider, release: () => release(false) }
    },
    genOf: (text: string) => gens.get(text) ?? 0,
    noteGen: (text: string, gen: number) => gens.set(text, Math.max(gen, gens.get(text) ?? 0)),
    knownTexts: () => [...new Set([...gens.keys(), ...[...opened].map(held => held.text)])],
    closeTabSocket() {
      opened.forEach(destroy)
      gens.clear()
      socket?.destroy()
      socket = undefined
    },
  }
}

export const { open, connected, onSocket, holdSynced, genOf, noteGen, knownTexts, closeTabSocket } = createTab()

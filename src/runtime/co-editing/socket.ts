// The tab's one WebSocket to the site's server, how long a join or the ask before it may take, the editor ID it asks the server for before each join, a session-aware provider with a fresh document for each join that writes under that ID and names it and the pairs it kept, the same at every sign-in, the joins an action may hold open, the gen the server last named to the tab for each text, and each ended session's record of its person's unsaved words on its text, until a session builds on it or the tab signs out.
import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider'
import * as Y from 'yjs'
import type { Seen } from './contracts'
import type { OwnChanges } from './own-changes'
import { COLLABORATION_ROUTE, ID_ROUTE, pairOf, routeUnder } from './shared-text'
import type { Issued } from './shared-text'

export function collaborationUrl(page: Pick<Location, 'protocol' | 'host'>, baseURL: string) {
  const path = routeUnder(baseURL, COLLABORATION_ROUTE)
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${path}`
}

export const JOIN_MS = 10_000

const isIssued = (body: unknown): body is Issued => Number.isSafeInteger((body as Issued | undefined)?.clientId) && (body as Issued).clientId >= 1 && typeof (body as Issued).grant === 'string'

export async function askEditorId(text: string, gen: number, baseURL: string): Promise<Issued | 'refused' | undefined> {
  try {
    const response = await fetch(routeUnder(baseURL, ID_ROUTE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, gen }), credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(JOIN_MS) })
    if (response.status === 401 || response.status === 403) {
      return 'refused'
    }
    const body: unknown = await response.json()
    return isIssued(body) ? body : undefined
  }
  catch {
    return undefined
  }
}

export interface Opened {
  text: string
  provider: HocuspocusProvider
  release: (atOnce: boolean) => void
  hold: () => () => void
}

type SocketEvent = 'status' | 'disconnect'

interface Held { text: string, provider: HocuspocusProvider, holders: number }

export interface WindowRecord { doc: Y.Doc, own: OwnChanges, seen?: Seen, base?: Uint8Array }

function createTab() {
  let socket: HocuspocusProviderWebsocket | undefined
  const opened = new Set<Held>()
  const gens = new Map<string, number>()
  const records = new Map<string, WindowRecord[]>()
  const recordKey = (user: string, text: string) => JSON.stringify([user, text])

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

  function open(text: string, room: string, baseURL: string, issued?: Issued, pairs: () => Iterable<string> = () => []): Opened {
    const document = new Y.Doc()
    issued && (document.clientID = issued.clientId)
    let token: string | undefined
    const provider = new HocuspocusProvider({ websocketProvider: tabSocket(baseURL), name: room, document, sessionAwareness: true, token: () => token ??= issued ? [...new Set([pairOf(issued), ...pairs()])].join(',') : '' })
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
    noteGen: (text: string, gen: number) => gens.set(text, gen),
    knownTexts: () => [...new Set([...gens.keys(), ...[...opened].map(held => held.text)])],
    keepRecord(user: string, text: string, record: WindowRecord) {
      if (import.meta.server) {
        return
      }
      const key = recordKey(user, text)
      records.set(key, [...records.get(key) ?? [], record])
    },
    takeRecord(user: string, text: string) {
      const key = recordKey(user, text)
      const kept = records.get(key)
      const record = kept?.pop()
      kept?.length || records.delete(key)
      return record
    },
    closeTabSocket() {
      opened.forEach(destroy)
      gens.clear()
      records.clear()
      socket?.destroy()
      socket = undefined
    },
  }
}

export const { open, connected, onSocket, holdSynced, genOf, noteGen, knownTexts, keepRecord, takeRecord, closeTabSocket } = createTab()

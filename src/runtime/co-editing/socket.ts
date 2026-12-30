// The tab's one WebSocket to the site's server, how long a join or the ask before it may take, the editor ID it asks the server for before each join, answered with the user the server found the cookie names, a session-aware provider with a fresh document for each join, keeping what is deleted from it and never what it can't place yet, that writes under that ID and names it and the pairs it kept, the same at every sign-in, the joins an action may hold open, every text the tab has opened since it signed in, the ops it has started since then, the gen the server last named to the tab for each text, and each ended session's record of its person's unsaved words on its text, until a session builds on it, a session of someone else joins, or the tab signs out, and the grant of every editor ID the tab was issued since it signed in, for the person it was issued to, until a session of someone else joins.
import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider'
import * as Y from 'yjs'
import type { Seen } from './contracts'
import type { OwnChanges } from './own-changes'
import { COLLABORATION_ROUTE, ID_ROUTE, pairOf, routeUnder } from './shared-text'
import { dropWaiting } from './waiting'
import type { Issued } from './shared-text'

export function collaborationUrl(page: Pick<Location, 'protocol' | 'host'>, baseURL: string) {
  const path = routeUnder(baseURL, COLLABORATION_ROUTE)
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${path}`
}

export const JOIN_MS = 10_000

export interface IdAnswer extends Issued { user: string }

const isAnswer = (body: unknown): body is IdAnswer => Number.isSafeInteger((body as IdAnswer | undefined)?.clientId) && (body as IdAnswer).clientId >= 1 && typeof (body as IdAnswer).grant === 'string' && typeof (body as IdAnswer).user === 'string'

export async function askEditorId(text: string, gen: number, baseURL: string): Promise<IdAnswer | 'refused' | undefined> {
  try {
    const response = await fetch(routeUnder(baseURL, ID_ROUTE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, gen }), credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(JOIN_MS) })
    if (response.status === 401 || response.status === 403) {
      return 'refused'
    }
    const body: unknown = await response.json()
    return isAnswer(body) ? body : undefined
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
  const joined = new Set<string>()
  const records = new Map<string, Map<string, WindowRecord[]>>()
  const grants = new Map<string, Map<number, string>>()
  const started = new Set<string>()
  let ops = 0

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
    const document = new Y.Doc({ gc: false })
    issued && (document.clientID = issued.clientId)
    let token: string | undefined
    const provider = new HocuspocusProvider({ websocketProvider: tabSocket(baseURL), name: room, document, sessionAwareness: true, token: () => token ??= issued ? [...new Set([pairOf(issued), ...pairs()])].join(',') : '' })
    document.on('afterTransaction', (transaction: Y.Transaction) => transaction.origin === provider && dropWaiting(document))
    const held: Held = { text, provider, holders: 0 }
    opened.add(held)
    joined.add(text)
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
    newOpId() {
      const opId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++ops}`
      started.add(opId)
      return opId
    },
    startedHere: (opId: string | undefined) => opId !== undefined && started.has(opId),
    genOf: (text: string) => gens.get(text) ?? 0,
    noteGen: (text: string, gen: number) => gens.set(text, gen),
    knownTexts: () => [...new Set([...gens.keys(), ...joined])],
    keepRecord(user: string, text: string, record: WindowRecord) {
      if (import.meta.server) {
        return
      }
      const texts = records.get(user) ?? records.set(user, new Map()).get(user)!
      texts.set(text, [...texts.get(text) ?? [], record])
    },
    keepRecordsOf(user: string) {
      ;[...records.keys()].forEach(other => other === user || records.delete(other))
      ;[...grants.keys()].forEach(other => other === user || grants.delete(other))
    },
    takeRecord: (user: string, text: string) => records.get(user)?.get(text)?.pop(),
    keepGrant(user: string, clientId: number, pair: string) {
      const issued = grants.get(user) ?? grants.set(user, new Map()).get(user)!
      issued.set(clientId, pair)
    },
    grantOf: (user: string, clientId: number) => grants.get(user)?.get(clientId),
    closeTabSocket() {
      opened.forEach(destroy)
      gens.clear()
      joined.clear()
      records.clear()
      grants.clear()
      started.clear()
      socket?.destroy()
      socket = undefined
    },
  }
}

export const { open, connected, onSocket, holdSynced, newOpId, startedHere, genOf, noteGen, knownTexts, keepRecord, keepRecordsOf, takeRecord, keepGrant, grantOf, closeTabSocket } = createTab()

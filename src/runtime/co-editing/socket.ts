// The one WebSocket each tab opens to the site's server, the provider each room has in the tab, each with a new document, and the newest epoch the tab knows for each text it has co-edited.
import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider'
import { COLLABORATION_ROUTE, siteTextName } from './shared-text'

export function collaborationUrl(page: Pick<Location, 'protocol' | 'host'>, baseURL: string) {
  const path = `/${baseURL}/${COLLABORATION_ROUTE}`.replace(/\/{2,}/g, '/')
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${path}`
}

export function createTab() {
  let socket: HocuspocusProviderWebsocket | undefined
  const texts = new Map<string, { provider: HocuspocusProvider, holders: number, closed: boolean }>()
  const epochs = new Map<string, number>()

  function tabSocket(baseURL: string) {
    return socket ??= new HocuspocusProviderWebsocket({
      url: collaborationUrl(location, baseURL),
      delay: 1000,
      factor: 2,
      maxDelay: 30_000,
      maxAttempts: 0,
    })
  }

  function forget(provider: HocuspocusProvider) {
    const providers = socket?.configuration.providerMap
    providers?.get(provider.effectiveName) === provider && providers.delete(provider.effectiveName)
  }

  function holdSharedText(name: string, baseURL: string) {
    let held = texts.get(name)
    if (!held) {
      const provider = new HocuspocusProvider({ websocketProvider: tabSocket(baseURL), name: siteTextName(location.host, name) })
      provider.attach()
      const text = { provider, holders: 0, closed: false }
      provider.on('close', () => text.closed = socket?.status === WebSocketStatus.Connected)
      provider.on('authenticated', () => text.closed = false)
      held = text
      texts.set(name, held)
    }
    return { provider: held.provider, name: siteTextName(location.host, name), release: holding(name, held) }
  }

  function holding(name: string, held: { provider: HocuspocusProvider, holders: number, closed: boolean }) {
    held.holders++
    let released = false
    return ({ keepDocument = false } = {}) => {
      if (released) {
        return
      }
      released = true
      if (--held.holders === 0 && texts.get(name) === held) {
        texts.delete(name)
        held.closed && forget(held.provider)
        held.provider.destroy()
        keepDocument || held.provider.document.destroy()
      }
    }
  }

  function closeTabSocket() {
    texts.forEach(({ provider }) => {
      provider.destroy()
      provider.document.destroy()
    })
    texts.clear()
    epochs.clear()
    socket?.destroy()
    socket = undefined
  }

  return {
    holdSharedText,
    closeTabSocket,
    epochOf: (text: string) => epochs.get(text) ?? 0,
    knownTexts: () => [...epochs.keys()],
    holdSynced(text: string) {
      const name = `${text}@${epochs.get(text) ?? 0}`
      const held = texts.get(name)
      return held?.provider.synced ? { provider: held.provider, release: holding(name, held) } : undefined
    },
    noteEpoch: (text: string, epoch: number) => epochs.set(text, Math.max(epoch, epochs.get(text) ?? 0)),
  }
}

export const { holdSharedText, closeTabSocket, epochOf, noteEpoch, knownTexts, holdSynced } = createTab()

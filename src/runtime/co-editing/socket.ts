// The one WebSocket each tab opens to the site's server, and the one shared document each text has in the tab, which a text moving to another version takes with it.
import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import { COLLABORATION_ROUTE, siteTextName } from './shared-text'

export function collaborationUrl(page: Pick<Location, 'protocol' | 'host'>, baseURL: string) {
  const path = `/${baseURL}/${COLLABORATION_ROUTE}`.replace(/\/{2,}/g, '/')
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${path}`
}

export function createTab() {
  let socket: HocuspocusProviderWebsocket | undefined
  const texts = new Map<string, { provider: HocuspocusProvider, holders: number, closed: boolean }>()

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

  function holdSharedText(name: string, baseURL: string, document?: Y.Doc) {
    let held = texts.get(name)
    if (!held) {
      const provider = new HocuspocusProvider({ websocketProvider: tabSocket(baseURL), name: siteTextName(location.host, name), ...document && { document } })
      provider.attach()
      const text = { provider, holders: 0, closed: false }
      provider.on('close', () => text.closed = socket?.status === WebSocketStatus.Connected)
      provider.on('authenticated', () => text.closed = false)
      held = text
      texts.set(name, held)
    }
    held.holders++
    const { provider } = held
    let released = false
    return {
      provider,
      release({ keepDocument = false } = {}) {
        if (released) {
          return
        }
        released = true
        if (--held.holders === 0 && texts.get(name) === held) {
          texts.delete(name)
          held.closed && forget(provider)
          provider.destroy()
          keepDocument || provider.document.destroy()
        }
      },
    }
  }

  function closeTabSocket() {
    texts.forEach(({ provider }) => {
      provider.destroy()
      provider.document.destroy()
    })
    texts.clear()
    socket?.destroy()
    socket = undefined
  }

  return { holdSharedText, closeTabSocket }
}

export const { holdSharedText, closeTabSocket } = createTab()

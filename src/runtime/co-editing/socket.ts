// The one WebSocket a tab opens to the site's server, and the one shared document each text has in the tab.
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { COLLABORATION_ROUTE, siteTextName } from './shared-text'

let socket: HocuspocusProviderWebsocket | undefined
const texts = new Map<string, { provider: HocuspocusProvider, holders: number }>()

export function collaborationUrl(page: Pick<Location, 'protocol' | 'host'>, baseURL: string) {
  const path = `/${baseURL}/${COLLABORATION_ROUTE}`.replace(/\/{2,}/g, '/')
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${path}`
}

function tabSocket(baseURL: string) {
  return socket ??= new HocuspocusProviderWebsocket({
    url: collaborationUrl(location, baseURL),
    delay: 1000,
    factor: 2,
    maxDelay: 30_000,
    maxAttempts: 0,
  })
}

export function holdSharedText(name: string, baseURL: string) {
  let held = texts.get(name)
  if (!held) {
    const provider = new HocuspocusProvider({ websocketProvider: tabSocket(baseURL), name: siteTextName(location.host, name) })
    provider.attach()
    held = { provider, holders: 0 }
    texts.set(name, held)
  }
  held.holders++
  const { provider } = held
  let released = false
  return {
    provider,
    release() {
      if (released) {
        return
      }
      released = true
      if (--held.holders === 0 && texts.get(name) === held) {
        texts.delete(name)
        provider.destroy()
        provider.document.destroy()
      }
    },
  }
}

export function closeTabSocket() {
  texts.forEach(({ provider }) => {
    provider.destroy()
    provider.document.destroy()
  })
  texts.clear()
  socket?.destroy()
  socket = undefined
}

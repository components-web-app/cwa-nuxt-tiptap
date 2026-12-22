// The one WebSocket a tab opens to the site's server, and the one shared document each text has in the tab.
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { COLLABORATION_ROUTE, siteTextName } from './shared-text'

let socket: HocuspocusProviderWebsocket | undefined
const texts = new Map<string, { provider: HocuspocusProvider, holders: number }>()

function tabSocket() {
  return socket ??= new HocuspocusProviderWebsocket({
    url: `${location.origin.replace(/^http/, 'ws')}${COLLABORATION_ROUTE}`,
    delay: 1000,
    factor: 2,
    maxDelay: 30_000,
    maxAttempts: 0,
  })
}

export function holdSharedText(name: string) {
  let held = texts.get(name)
  if (!held) {
    const provider = new HocuspocusProvider({ websocketProvider: tabSocket(), name: siteTextName(location.host, name) })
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

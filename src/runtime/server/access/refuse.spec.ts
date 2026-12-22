import { describe, expect, test } from 'vitest'
import type { Connection } from '@hocuspocus/server'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { refuse } from './refuse'

const NAME = 'site.test/_api/component/html_contents/1#html'

describe('refusing one connection to a text', () => {
  test.each([
    ['a window', NAME],
    ['a window sharing its tab\'s socket', `${NAME}\0session`],
  ])('tells %s it is refused before closing it as forbidden', (_who, messageAddress) => {
    const provider = new HocuspocusProvider({ websocketProvider: new HocuspocusProviderWebsocket({ url: 'ws://127.0.0.1:9', autoConnect: false }), name: NAME })
    const heard: unknown[] = []
    provider.on('authenticationFailed', ({ reason }: { reason: string }) => heard.push(reason))
    const connection = { messageAddress, send: (data: Uint8Array) => provider.onMessage({ data } as MessageEvent), close: (event: { code: number }) => heard.push(event.code) }

    refuse(connection as unknown as Connection)

    expect(heard).toEqual(['Forbidden', 4403])
    provider.destroy()
  })
})

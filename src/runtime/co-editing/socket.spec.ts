import { describe, expect, test, vi } from 'vitest'
import { closeTabSocket, collaborationUrl, createTab, holdSharedText } from './socket'

const made = vi.hoisted(() => ({ providers: [] as { name: string, attached: boolean, destroyed: boolean, closesSent: number, emit: (event: string) => void, document: { destroyed: boolean, destroy: () => void } }[], sockets: [] as { url: string, destroyed: boolean }[] }))
type Made = (typeof made.providers)[number]
const fake = (provider: unknown) => provider as Made

vi.mock('@hocuspocus/provider', () => ({
  WebSocketStatus: { Connected: 'connected', Disconnected: 'disconnected' },
  HocuspocusProviderWebsocket: class {
    url: string
    destroyed = false
    status = 'connected'
    configuration = { providerMap: new Map<string, unknown>() }
    constructor({ url }: { url: string }) {
      this.url = url
      made.sockets.push(this)
    }

    destroy() {
      this.destroyed = true
    }
  },
  HocuspocusProvider: class {
    name: string
    attached = false
    destroyed = false
    closesSent = 0
    listeners = new Map<string, (() => void)[]>()
    socket: { configuration: { providerMap: Map<string, unknown> } }
    document = { destroyed: false, destroy() {
      this.destroyed = true
    } }

    constructor({ name, document, websocketProvider }: { name: string, document?: Made['document'], websocketProvider: { configuration: { providerMap: Map<string, unknown> } } }) {
      this.name = name
      this.socket = websocketProvider
      document && (this.document = document)
      made.providers.push(this)
    }

    get effectiveName() {
      return this.name
    }

    on(event: string, listener: () => void) {
      this.listeners.set(event, [...this.listeners.get(event) ?? [], listener])
    }

    emit(event: string) {
      this.listeners.get(event)?.forEach(listener => listener())
    }

    attach() {
      this.attached = true
      this.socket.configuration.providerMap.set(this.name, this)
    }

    destroy() {
      this.destroyed = true
      if (this.socket.configuration.providerMap.get(this.name) === this) {
        this.closesSent++
        this.socket.configuration.providerMap.delete(this.name)
      }
    }
  },
}))

describe('the address a tab co-edits at', () => {
  test('is under the site\'s base URL, with or without its slashes', () => {
    expect(['/', '/sub/', '/sub', 'sub/', '/a/b/'].map(base => collaborationUrl({ protocol: 'http:', host: 'site.test' }, base))).toEqual([
      'ws://site.test/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/a/b/_cwa/collaboration',
    ])
  })

  test('is secure when the page is', () => {
    expect(collaborationUrl({ protocol: 'https:', host: 'site.test:8443' }, '/sub/')).toBe('wss://site.test:8443/sub/_cwa/collaboration')
  })
})

describe('the shared texts a tab holds', () => {
  test('a text another moved to shares the document it moved with, and letting the first one go keeps that document', () => {
    const tab = createTab()
    const live = tab.holdSharedText('/live#html', '/')
    const draft = tab.holdSharedText('/draft#html', '/', live.provider.document)

    live.release({ keepDocument: true })

    expect([draft.provider.document === live.provider.document, fake(live.provider).destroyed, fake(live.provider).document.destroyed]).toEqual([true, true, false])
    tab.closeTabSocket()
  })

  test('a text already held keeps its own document when another moves to it', () => {
    const tab = createTab()
    const held = tab.holdSharedText('/draft#html', '/')
    const live = tab.holdSharedText('/live#html', '/')

    const moved = tab.holdSharedText('/draft#html', '/', live.provider.document)

    expect([moved.provider === held.provider, moved.provider.document === live.provider.document]).toEqual([true, false])
    tab.closeTabSocket()
  })

  test('one text held twice is one provider over the tab\'s one socket, named for the site, kept until both let go', () => {
    const tab = createTab()
    const [one, two] = [tab.holdSharedText('/_api/a#html', '/'), tab.holdSharedText('/_api/a#html', '/')]
    const other = tab.holdSharedText('/_api/b#html', '/')
    one.release()
    const afterOne = fake(one.provider).destroyed
    two.release()

    expect([one.provider === two.provider, other.provider === one.provider, fake(one.provider).name, fake(one.provider).attached, afterOne, fake(one.provider).destroyed, fake(one.provider).document.destroyed, fake(other.provider).destroyed, made.sockets.filter(socket => !socket.destroyed).length]).toEqual([true, false, `${location.host}/_api/a#html`, true, false, true, true, false, 1])
    tab.closeTabSocket()
  })

  test('a text the server closed is let go without closing it again, as the server would hold that close for the next window to open it on the tab\'s socket', () => {
    const tab = createTab()
    const closed = tab.holdSharedText('/_api/a#html', '/')
    const open = tab.holdSharedText('/_api/b#html', '/')
    const reopened = tab.holdSharedText('/_api/c#html', '/')
    fake(closed.provider).emit('close')
    fake(reopened.provider).emit('close')
    fake(reopened.provider).emit('authenticated')

    closed.release()
    open.release()
    reopened.release()

    expect([closed, open, reopened].map(({ provider }) => [fake(provider).destroyed, fake(provider).closesSent])).toEqual([[true, 0], [true, 1], [true, 1]])
    tab.closeTabSocket()
  })

  test('a text whose socket dropped and came back is closed on the server when let go before it is open again, as only the server\'s own close is held back', () => {
    const tab = createTab()
    const dropped = tab.holdSharedText('/_api/a#html', '/')
    const socket = made.sockets.at(-1) as unknown as { status: string }
    socket.status = 'disconnected'
    fake(dropped.provider).emit('close')
    socket.status = 'connected'

    dropped.release()

    expect([fake(dropped.provider).destroyed, fake(dropped.provider).closesSent]).toEqual([true, 1])
    tab.closeTabSocket()
  })

  test('a hold released twice lets go once, so another holder keeps the provider', () => {
    const tab = createTab()
    const [one, two] = [tab.holdSharedText('/_api/a#html', '/'), tab.holdSharedText('/_api/a#html', '/')]

    one.release()
    one.release()

    expect([fake(two.provider).destroyed]).toEqual([false])
    tab.closeTabSocket()
  })

  test('a release of a provider the tab no longer holds leaves the one opened since', () => {
    const tab = createTab()
    const old = tab.holdSharedText('/_api/a#html', '/')
    tab.closeTabSocket()
    const fresh = tab.holdSharedText('/_api/a#html', '/')

    old.release()

    expect([old.provider === fresh.provider, fake(fresh.provider).destroyed, tab.holdSharedText('/_api/a#html', '/').provider === fresh.provider]).toEqual([false, false, true])
    tab.closeTabSocket()
  })

  test('closing the tab\'s socket destroys every provider and the socket, and the next hold opens a new socket', () => {
    const tab = createTab()
    const held = tab.holdSharedText('/_api/a#html', '/')
    const socketsBefore = made.sockets.length
    tab.closeTabSocket()
    const closed = [fake(held.provider).destroyed, fake(held.provider).document.destroyed, made.sockets.at(-1)!.destroyed]
    tab.holdSharedText('/_api/a#html', '/sub/')

    expect([closed, made.sockets.length - socketsBefore, made.sockets.at(-1)!.url]).toEqual([[true, true, true], 1, `ws://${location.host}/sub/_cwa/collaboration`])
    tab.closeTabSocket()
  })

  test('the page has one tab, whose holds these are', () => {
    const one = holdSharedText('/_api/a#html', '/')
    const two = holdSharedText('/_api/a#html', '/')

    expect(one.provider).toBe(two.provider)
    closeTabSocket()
  })
})

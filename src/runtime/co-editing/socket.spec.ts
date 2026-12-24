import { describe, expect, test, vi } from 'vitest'
import { closeTabSocket, collaborationUrl, createTab, holdSharedText } from './socket'

const made = vi.hoisted(() => ({ providers: [] as { name: string, attached: boolean, destroyed: boolean, document: { destroyed: boolean, destroy: () => void } }[], sockets: [] as { url: string, destroyed: boolean }[] }))
type Made = (typeof made.providers)[number]
const fake = (provider: unknown) => provider as Made

vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProviderWebsocket: class {
    url: string
    destroyed = false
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
    document = { destroyed: false, destroy() {
      this.destroyed = true
    } }

    constructor({ name, document }: { name: string, document?: Made['document'] }) {
      this.name = name
      document && (this.document = document)
      made.providers.push(this)
    }

    attach() {
      this.attached = true
    }

    destroy() {
      this.destroyed = true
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

// @vitest-environment node
import { afterEach, describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import WebSocket from 'ws'
import { Document, Server } from '@hocuspocus/server'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { guardServerRecords, MESSAGE_LIMIT } from './server-records'
import { STORED } from './shared-field'
import { OUTSIDE } from '../../co-editing/replaced'

const NAME = 'text'
const LOCAL = { source: 'local' as const }
const open: { close: () => unknown }[] = []

afterEach(async () => {
  await Promise.all(open.splice(0).reverse().map(item => item.close()))
})

async function serve() {
  const server = new Server({ port: 0, address: '127.0.0.1', quiet: true, stopOnSignals: false, extensions: [guardServerRecords()] })
  await server.listen()
  open.push({ close: () => server.destroy() })
  return { server, url: `ws://127.0.0.1:${server.address.port}` }
}

async function window(url: string) {
  const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocket, maxAttempts: 1 })
  const provider = new HocuspocusProvider({ websocketProvider: socket, name: NAME })
  provider.attach()
  const refused: string[] = []
  provider.on('authenticationFailed', ({ reason }: { reason: string }) => refused.push(reason))
  open.push({ close: () => {
    provider.destroy()
    socket.destroy()
  } })
  await new Promise<void>(resolve => provider.on('synced', () => resolve()))
  return { socket, doc: provider.document, refused }
}

async function served(server: Server) {
  for (let tries = 0; tries < 100 && !server.hocuspocus.documents.get(NAME); tries++) {
    await settle()
  }
  return server.hocuspocus.documents.get(NAME) as Document
}

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))

async function withRecords() {
  const { server, url } = await serve()
  const seen = await window(url)
  const document = await served(server)
  document.transact(() => {
    document.getMap(STORED).set('@l 1', '<p>Saved</p>')
    document.getMap(OUTSIDE).set('saved', new Uint8Array([1]))
  }, LOCAL)
  await settle()
  return { server, url, seen, document }
}

const records = (doc: Y.Doc) => [doc.getMap(STORED).toJSON(), doc.getMap(OUTSIDE).toJSON()]

describe('a window cannot write the records only the server keeps in a shared text', () => {
  test.each([STORED, OUTSIDE])('a window adding an entry to %s is refused as forbidden, and the record is unchanged', async (record) => {
    const { seen, document } = await withRecords()
    const before = records(document)

    seen.doc.getMap(record).set('forged', 'mine')
    await settle()

    expect([seen.refused, records(document)]).toEqual([['Forbidden'], before])
  })

  test('a window replacing the server\'s entry is refused, and the entry is unchanged', async () => {
    const { seen, document } = await withRecords()
    const before = records(document)

    seen.doc.getMap(STORED).set('@l 1', '<p>Forged</p>')
    await settle()

    expect([seen.refused, records(document)]).toEqual([['Forbidden'], before])
  })

  test.each([[STORED, '@l 1'], [OUTSIDE, 'saved']])('a window deleting an entry from %s is refused, and the entry stays', async (record, key) => {
    const { seen, document } = await withRecords()
    const before = records(document)

    seen.doc.getMap(record).delete(key)
    await settle()

    expect([seen.refused, records(document)]).toEqual([['Forbidden'], before])
  })

  function ahead(document: Document, change: (doc: Y.Doc) => void) {
    const doc = new Y.Doc()
    doc.clientID = document.clientID
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(document))
    change(doc)
    return doc
  }

  const withoutDeletions = (update: Uint8Array, doc: Y.Doc) => {
    const deletions = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc)).length - 1
    return new Uint8Array([...update.slice(0, update.length - deletions), 0])
  }

  test('a window\'s update that replaces the server\'s entry without deleting it is refused', async () => {
    const document = new Document(NAME)
    document.getMap(STORED).set('@l 1', '<p>Saved</p>')
    const forger = new Y.Doc()
    Y.applyUpdate(forger, Y.encodeStateAsUpdate(document))
    const since = Y.encodeStateVector(forger)
    forger.getMap(STORED).set('@l 1', '<p>Forged</p>')
    const forged = withoutDeletions(Y.encodeStateAsUpdate(forger, since), forger)
    const check = new Y.Doc()
    Y.applyUpdate(check, Y.encodeStateAsUpdate(document))
    Y.applyUpdate(check, forged)
    expect(check.getMap(STORED).get('@l 1')).toBe('<p>Forged</p>')

    await expect(guardServerRecords().beforeSync!({ document, type: 2, payload: forged } as never)).rejects.toMatchObject({ code: 4403 })
  })

  test('a window\'s update that leans on something the server does not hold is refused', async () => {
    const document = new Document(NAME)
    const elsewhere = new Y.Doc()
    elsewhere.getXmlFragment('default').insert(0, [new Y.XmlText('a')])
    const forger = new Y.Doc()
    Y.applyUpdate(forger, Y.encodeStateAsUpdate(elsewhere))
    const since = Y.encodeStateVector(forger)
    ;(forger.getXmlFragment('default').get(0) as Y.XmlText).insert(1, 'b')

    await expect(guardServerRecords().beforeSync!({ document, type: 2, payload: Y.encodeStateAsUpdate(forger, since) } as never)).rejects.toMatchObject({ code: 4403 })
  })

  test('a window\'s deletion of what the server has not made yet is refused', async () => {
    const document = new Document(NAME)
    document.getMap(STORED).set('@l 1', '<p>Saved</p>')
    const later = ahead(document, (doc) => {
      doc.getMap(STORED).set('@l 2', '<p>Next</p>')
      doc.getMap(STORED).delete('@l 2')
    })

    await expect(guardServerRecords().beforeSync!({ document, type: 2, payload: Y.encodeStateAsUpdate(later, Y.encodeStateVector(later)) } as never)).rejects.toMatchObject({ code: 4403 })
  })

  test('a window\'s first sync step, which only names what it has, is let through', async () => {
    const document = new Document(NAME)

    await expect(guardServerRecords().beforeSync!({ document, type: 0, payload: Y.encodeStateVector(new Y.Doc()) } as never)).resolves.toBeUndefined()
  })

  test('a window typing, and typing again after it reconnects, is let through with the records it holds from the server', async () => {
    const { server, url, seen, document } = await withRecords()
    await window(url)

    seen.doc.getXmlFragment('default').insert(0, [new Y.XmlText('Typed')])
    ;(seen.doc.getXmlFragment('default').get(0) as Y.XmlText).delete(0, 1)
    document.transact(() => document.getMap(OUTSIDE).delete('saved'), LOCAL)
    await settle()
    seen.socket.disconnect()
    await settle()
    seen.doc.transact(() => {
      seen.doc.getXmlFragment('default').insert(1, [new Y.XmlText(' offline!')])
      ;(seen.doc.getXmlFragment('default').get(1) as Y.XmlText).delete(8, 1)
    })
    await seen.socket.connect()
    await settle(100)

    expect([seen.refused, (await served(server)).getXmlFragment('default').toString(), records(document)]).toEqual([[], 'yped offline', [{ '@l 1': '<p>Saved</p>' }, {}]])
  })

  test('the server\'s own changes and a linked server\'s change to the records reach the window, and the window stays', async () => {
    const { seen, document } = await withRecords()
    const linked = new Y.Doc()
    Y.applyUpdate(linked, Y.encodeStateAsUpdate(document))
    const since = Y.encodeStateVector(linked)
    linked.getMap(OUTSIDE).set('replaced', { id: 'l 2' })
    linked.getMap(STORED).delete('@l 1')

    Y.applyUpdate(document, Y.encodeStateAsUpdate(linked, since), { source: 'redis' })
    document.transact(() => document.getMap(STORED).set('@l 2', '<p>Again</p>'), LOCAL)
    await settle()
    seen.doc.getXmlFragment('default').insert(0, [new Y.XmlText('Typed')])
    await settle()

    expect([seen.refused, records(seen.doc)]).toEqual([[], [{ '@l 2': '<p>Again</p>' }, { saved: new Uint8Array([1]), replaced: { id: 'l 2' } }]])
  })
})

describe('a window\'s message is limited in size', () => {
  const sized = (bytes: number) => ({ update: new Uint8Array(bytes) }) as never

  test('one over 1 MB is refused as forbidden', async () => {
    await expect(guardServerRecords().beforeHandleMessage!(sized(MESSAGE_LIMIT + 1))).rejects.toMatchObject({ code: 4403 })
  })

  test('one of 1 MB is let through', async () => {
    await expect(guardServerRecords().beforeHandleMessage!(sized(MESSAGE_LIMIT))).resolves.toBeUndefined()
  })
})

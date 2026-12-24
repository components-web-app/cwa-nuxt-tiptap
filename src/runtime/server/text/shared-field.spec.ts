import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { Document } from '@hocuspocus/server'
import { ASKING_MS, createSharedField, retried, TextEnded } from './shared-field'
import type { EndedFor, FieldApi } from './shared-field'
import { createRecords, decodeEntry, ledgerOf, outsideOf, readRow, waitsIn } from './records'
import type { Replaced } from './records'
import { createTexts } from './text'
import { FIELD } from './y-document'
import { createFakeCwaApi } from '../../../../test/utils/fake-cwa-api'
import type { FakeCwaApi } from '../../../../test/utils/fake-cwa-api'
import { hub, lossyHub } from '../../../../test/utils/catch-up-bus'
import { CATCH_UP_MS, createCatchUp } from '../linking/peer-catch-up'
import { createRecordsLink } from '../linking/records-link'
import { createTyping } from '../saving/typing'
import { createServerStates, leave, mineOf, setMine, whileSaving } from './server-state'
import { encodeUpdate } from './encoded-update'
import type { ServerStates } from './server-state'
import { linkStates, sendOwn } from '../../../../test/utils/linked-states'

const LIVE = '/_api/component/html_contents/1'
const texts = createTexts([])

function fakeApi(html: string, at = LIVE) {
  const writes: string[] = []
  const { api, fields } = createFakeCwaApi({ iri: at, live: { html, version: 1 }, publishable: false, saved: written => writes.push(written) })
  return { api: Object.assign(api, { writes }), fields }
}

const recordsOf = new WeakMap<Y.Doc, Y.Doc>()
const statesOf = new WeakMap<Y.Doc, ServerStates>()

function sharedOn(...[doc, published, field, fields, , origin, options]: Parameters<typeof createSharedField>) {
  const records = createRecords()
  const states = createServerStates(records)
  recordsOf.set(doc, records)
  statesOf.set(doc, states)
  return createSharedField(doc, published, field, fields, texts, origin, { ...options, records, states })
}

function linkRecords(one: Y.Doc, two: Y.Doc, origin: unknown) {
  const [mine, theirs] = [recordsOf.get(one)!, recordsOf.get(two)!]
  mine.on('update', (update: Uint8Array, by: unknown) => by !== origin && Y.applyUpdate(theirs, update, origin))
  theirs.on('update', (update: Uint8Array, by: unknown) => by !== origin && Y.applyUpdate(mine, update, origin))
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine), origin)
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), origin)
  linkStates(statesOf.get(one)!, statesOf.get(two)!)
}

function server(fields: FieldApi, windows: number[] = [], elsewhere: number[] = []) {
  const doc = new Y.Doc()
  return { doc, field: sharedOn(doc, LIVE, 'html', fields, texts, 'server', { windows: () => windows, catchUp: async () => elsewhere }) }
}

const REDIS = { source: 'redis' }
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function serverOnRedis(fields: FieldApi, bus: ReturnType<typeof hub>, id: string, windows: number[] = []) {
  const doc = new Document('text')
  windows.forEach(window => doc.awareness.states.set(window, {}))
  const catchUp = createCatchUp(bus.busFor(), id, () => doc, REDIS)
  return { doc, field: sharedOn(doc, LIVE, 'html', fields, texts, 'server', { windows: () => [...doc.awareness.getStates().keys()], catchUp: () => catchUp('text', doc) }) }
}

function link(one: Y.Doc, two: Y.Doc) {
  one.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && Y.applyUpdate(two, update, REDIS))
  two.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && Y.applyUpdate(one, update, REDIS))
  linkRecords(one, two, REDIS)
}

function linkedServers(fields: FieldApi) {
  const [one, two] = [server(fields), server(fields)]
  link(one.doc, two.doc)
  return [one, two] as const
}

function typeAs(doc: Y.Doc, client: number, words: string) {
  const window = new Y.Doc()
  window.clientID = client
  Y.applyUpdate(window, Y.encodeStateAsUpdate(doc))
  type(window, words)
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(doc)))
  window.destroy()
}

const replacedIn = (doc: Y.Doc) => outsideOf(recordsOf.get(doc)!).get('replaced') as Replaced | undefined

function storedDoc(state: string, of = LIVE) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, decodeEntry(readRow(state)[of]!).update)
  return doc
}

function type(doc: Y.Doc, words: string) {
  const paragraph = doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
  const text = paragraph.get(0) as Y.XmlText
  text.insert(text.length, words)
}

function htmlWrites(fields: FieldApi, held: (write: () => Promise<unknown>) => Promise<unknown>) {
  return { ...fields, write: async (...args: Parameters<FieldApi['write']>) => 'html' in args[3] ? held(() => fields.write(...args)) as never : fields.write(...args) }
}

describe('a field\'s shared text on the site\'s server', () => {
  test('is seeded from the stored HTML once, and saves what is typed as HTML', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' typed')

    await field.save('cookie')

    expect([api.live.html, texts.toHtml(doc), api.writes]).toEqual(['<p>Start typed</p>', '<p>Start typed</p>', ['<p>Start typed</p>']])
  })

  test('holds unsaved text only from what is typed until it is saved', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    const loaded = field.unsaved()
    type(doc, ' typed')
    const typed = field.unsaved()
    await field.save('cookie')

    expect([loaded, typed, field.unsaved()]).toEqual([false, true, false])
  })

  test('holds nothing unsaved once a server linked by Redis has saved what it shows, and holds what is typed after', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const [one, two] = linkedServers(fields)
    await one.field.load('cookie')
    await two.field.load('cookie')
    type(one.doc, ' typed')
    await two.field.save('cookie')
    const saved = one.field.unsaved()
    type(one.doc, ' more')

    expect([saved, one.field.unsaved()]).toEqual([false, true])
  })

  test('holds nothing unsaved for what a linked server\'s windows typed, which that server holds and saves', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const [one, two] = linkedServers(fields)
    await one.field.load('cookie')
    await two.field.load('cookie')
    type(one.doc, ' mine')
    await one.field.save('cookie')
    type(two.doc, ' theirs')
    const [theirs, held] = [one.field.unsaved(), two.field.unsaved()]
    type(one.doc, ' again')
    const again = one.field.unsaved()
    await two.field.save('cookie')

    expect([theirs, held, again, one.field.unsaved()]).toEqual([false, true, true, false])
  })

  test('a save on one linked server is read by the other as its own, from the saved state, never as a change from outside', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const [one, two] = [new Y.Doc(), new Y.Doc()]
    one.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && Y.applyUpdate(two, update, REDIS))
    two.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && Y.applyUpdate(one, update, REDIS))
    const outside: string[] = []
    const [first, second] = [one, two].map(doc => sharedOn(doc, LIVE, 'html', fields, texts, 'server', { outside: html => outside.push(html!) }))
    await first!.load('cookie')
    await second!.load('cookie')
    type(one, ' typed')
    await first!.save('cookie')
    type(two, ' more')

    await second!.refresh('cookie')

    expect([outside, ledgerOf(recordsOf.get(two)!).at, texts.toHtml(two)]).toEqual([[], { iri: LIVE, version: 2, html: '<p>Start typed</p>' }, '<p>Start typed more</p>'])
  })

  test('holds unsaved what is only deleted on this server', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const [one, two] = linkedServers(fields)
    await one.field.load('cookie')
    await two.field.load('cookie')
    type(one.doc, ' typed')
    await one.field.save('cookie')
    ;((one.doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 1)

    expect([one.field.unsaved(), two.field.unsaved()]).toEqual([true, false])
  })

  test('a save answers with the API\'s resource, naming no person who saved it', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    fields.write = async (cookie, iri, version, body) => ({ '@id': iri, 'html': body.html, '_metadata': { version: (version ?? 0) + 1, lastWrite: { clientId: 'server', userId: '/_api/users/someone', at: 'now' } } })
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' typed')

    expect(await field.save('cookie')).toEqual({ '@id': LIVE, 'html': '<p>Start typed</p>', '_metadata': { version: 2, lastWrite: { clientId: 'server', at: 'now' } } })
  })

  test('text typed and then deleted is not in the state it saves from the server\'s own document', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const doc = new Document('site.test/_api/component/html_contents/1#html')
    const field = sharedOn(doc, LIVE, 'html', fields, texts, 'server')
    await field.load('user=admin')
    type(doc, ' Removedword')
    const text = (doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText
    text.delete(5, ' Removedword'.length)
    await field.save('user=admin')

    const state = Buffer.from(readRow(api.state!.state)[LIVE]!.doc, 'base64').toString('latin1')
    expect([state.includes('Removedword'), state.includes('Start'), api.live.html]).toEqual([false, true, '<p>Start</p>'])
  })

  test('a save with nothing new answers with the resource as last read', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const { field } = server(fields)
    await field.load('cookie')

    expect(await field.save('cookie')).toEqual({ '@id': LIVE, '@type': 'HtmlContent', 'html': '<p>Start</p>', '_metadata': { version: 1 } })
  })

  test('a second server loading the same text takes the stored state and adds nothing', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const one = server(fields)
    await one.field.load('cookie')
    type(one.doc, ' one')
    await one.field.save('cookie')

    const two = server(fields)
    await two.field.load('cookie')

    expect([texts.toHtml(two.doc), api.writes.length]).toEqual(['<p>Start one</p>', 1])
  })

  test('two servers creating the text\'s state at once both load the one state, though the API refuses the second with a 500 from its database', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const one = server(fields)
    await one.field.load('cookie')
    let created = false
    const two = server({ ...fields, state: async (...args) => created ? fields.state(...args) : undefined, createState: async () => {
      created = true
      throw Object.assign(new Error('500'), { response: { status: 500 } })
    } })

    await two.field.load('cookie')
    type(one.doc, ' one')
    await one.field.save('cookie')

    expect(texts.toHtml(two.doc)).toBe('<p>Start</p>')
  })

  test('a 500 from creating the text\'s state, with no state stored after it, fails the load', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const failing = server({ ...fields, createState: async () => Promise.reject(Object.assign(new Error('500'), { response: { status: 500 } })) })

    await expect(failing.field.load('cookie')).rejects.toThrow('500')
  })

  test('two servers loading a never-edited text at the same moment both load it, though one saw the state the other made', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const [one, two] = [server(fields), server(fields)]

    const loaded = await Promise.allSettled([one.field.load('cookie'), two.field.load('cookie')])

    expect([loaded.map(({ status }) => status), api.requests.filter(({ method }) => method === 'POST').length, texts.toHtml(one.doc), texts.toHtml(two.doc)]).toEqual([['fulfilled', 'fulfilled'], 2, '<p>Start</p>', '<p>Start</p>'])
  })

  test('two servers creating a never-edited text\'s state at the same moment both load it, though the API answers the second 500 from its unique constraint, as ResourceVersionConflictStateProcessor rethrows it', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const [one, two] = [server(fields), server(fields)]
    api.racesNextState = true

    const loaded = await Promise.allSettled([one.field.load('cookie'), two.field.load('cookie')])

    expect([loaded.map(({ status }) => status), api.requests.filter(({ method }) => method === 'POST').length, texts.toHtml(one.doc), texts.toHtml(two.doc)]).toEqual([['fulfilled', 'fulfilled'], 2, '<p>Start</p>', '<p>Start</p>'])
  })

  test('a resource read without a version is never written without If-Match, which the API takes as unchecked, so a newer save by someone else is not overwritten', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const resource = fields.resource
    fields.resource = async (...args) => ({ ...await resource(...args), _metadata: {} })
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' mine')
    api.live = { html: '<p>Theirs</p>', version: 2 }

    await field.save('cookie').catch(() => {})

    expect(api.live.html).toBe('<p>Theirs</p>')
  })

  test('two servers saving at the same time merge their typing on the refusal and both words are kept once', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const one = server(fields)
    const two = server(fields)
    await one.field.load('cookie')
    await two.field.load('cookie')
    type(one.doc, ' one')
    type(two.doc, ' two')

    await one.field.save('cookie')
    await two.field.save('cookie')
    await one.field.refresh('cookie')

    const words = (html: string | null) => ['one', 'two'].map(word => (html ?? '').split(word).length - 1)
    expect([words(api.live.html), words(texts.toHtml(one.doc)), words(texts.toHtml(two.doc))]).toEqual([[1, 1], [1, 1], [1, 1]])
  })

  test('a change made outside, such as a restore, is applied and stays', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Second</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    await field.save('cookie')
    api.live = { html: '<p>Start</p><p>Outside</p>', version: api.live.version + 1 }

    await field.refresh('cookie')
    await field.save('cookie')

    expect([texts.toHtml(doc), api.live.html]).toEqual(['<p>Start</p><p>Outside</p>', '<p>Start</p><p>Outside</p>'])
  })

  test('restoring text the shared document saved earlier is a change from outside, and is applied', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' first')
    await field.save('cookie')
    type(doc, ' second')
    await field.save('cookie')
    api.live = { html: '<p>Start first</p>', version: api.live.version + 1 }

    await field.refresh('cookie')

    expect(texts.toHtml(doc)).toBe('<p>Start first</p>')
  })

  test('a server loading after a save and then a change from outside that undid it takes that change in, with no other server to tell it the save was stored', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' saved')
    await field.save('cookie')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }

    const other = server(fields)
    await other.field.load('cookie')

    expect(texts.toHtml(other.doc)).toBe('<p>Start</p>')
  })

  test('a save refused by a change from outside applies that change, also after a version that changed nothing, and keeps the typing it replaced for whoever typed it', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1])
    await field.load('cookie')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    typeAs(doc, 1, ' typed')
    api.live = { html: '<p>Start other</p>', version: api.live.version + 1 }

    await field.save('cookie')

    expect([texts.toHtml(doc), api.live.html, replacedIn(doc)]).toEqual(['<p>Start other</p>', '<p>Start other</p>', { id: `${LIVE} 3`, htmls: [{ html: '<p>Start typed</p>', asked: [1] }], theirs: 'Start other', asked: [1], by: expect.any(Number), until: expect.any(Number) }])
  })

  test('a server loading while another\'s save is refused by a change from outside applies that change once, and neither repeats that save\'s typing', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const one = server(fields)
    await one.field.load('cookie')
    type(one.doc, ' typed')
    api.live = { html: '<p>Start another</p>', version: api.live.version + 1 }
    api.live = { html: '<p>Start other</p>', version: api.live.version + 1 }
    const two = server(fields)
    const write = fields.write
    fields.write = async (cookie, iri, version, body) => {
      if (iri === LIVE && fields.write !== write) {
        fields.write = write
        await two.field.load('cookie')
        Y.applyUpdate(one.doc, Y.encodeStateAsUpdate(two.doc), 'redis')
        Y.applyUpdate(recordsOf.get(one.doc)!, Y.encodeStateAsUpdate(recordsOf.get(two.doc)!), 'redis')
      }
      return write(cookie, iri, version, body)
    }

    await one.field.save('cookie')

    const words = (html: string | null) => ['typed', 'other'].map(word => (html ?? '').split(word).length - 1)
    expect([words(texts.toHtml(one.doc)), words(texts.toHtml(two.doc)), words(api.live.html)]).toEqual([[0, 1], [0, 1], [0, 1]])
  })

  test('a server whose document showed a version only because it had not yet received an older change taken in applies that version before it saves, and keeps the typing it replaced for whoever typed it', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const oneApi = { ...fields }
    const one = server(oneApi)
    const two = server(fields, [1])
    await one.field.load('cookie')
    await two.field.load('cookie')
    api.live = { html: '<p>Start o1</p>', version: api.live.version + 1 }
    oneApi.resource = async (...args) => {
      const item = await fields.resource(...args)
      oneApi.resource = fields.resource
      api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
      await two.field.refresh('cookie')
      return item
    }
    await one.field.refresh('cookie')
    typeAs(two.doc, 1, ' typed')

    await two.field.save('cookie')

    expect([api.live.html, texts.toHtml(two.doc), replacedIn(two.doc)?.htmls[0]?.html]).toEqual(['<p>Start</p>', '<p>Start</p>', '<p>Start typed o1</p>'])
  })

  test('its own save coming back is not taken as a change from outside', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' saved')
    await field.save('cookie')
    type(doc, ' and more')

    await field.refresh('cookie')

    expect([texts.toHtml(doc), api.writes]).toEqual(['<p>Start saved and more</p>', ['<p>Start saved</p>']])
  })

  test.each([0, 1, 2, 3, 4, 5, 6, 7])('two servers linked by Redis, saving the same text at once while both type, never take each other\'s save for an outside change (interleaving %i)', async (seed) => {
    const { api, fields } = fakeApi('<p>Start</p>')
    let turn = seed
    const slow: FieldApi = Object.fromEntries(Object.entries(fields).map(([name, call]) => [name, async (...args: unknown[]) => {
      for (let wait = (turn = (turn * 7 + 3) % 11) % 4; wait > 0; wait--) {
        await Promise.resolve()
      }
      return (call as (...a: unknown[]) => unknown)(...args)
    }])) as never
    const one = server(slow)
    const two = server(slow)
    one.doc.on('update', (update: Uint8Array, origin: unknown) => origin !== 'redis' && Y.applyUpdate(two.doc, update, 'redis'))
    two.doc.on('update', (update: Uint8Array, origin: unknown) => origin !== 'redis' && Y.applyUpdate(one.doc, update, 'redis'))
    linkRecords(one.doc, two.doc, 'redis')
    await one.field.load('cookie')
    await two.field.load('cookie')

    const typed: string[] = []
    for (let round = 0; round < 6; round++) {
      typed.push(`a${round}`, `b${round}`)
      type(one.doc, ` a${round}`)
      const saves = [one.field.save('cookie'), two.field.save('cookie')]
      type(two.doc, ` b${round}`)
      await Promise.allSettled(saves)
      await Promise.allSettled([one.field.refresh('cookie'), two.field.refresh('cookie')])
    }
    await one.field.save('cookie')

    const missing = (html: string | null) => typed.filter(word => (html ?? '').split(` ${word}`).length !== 2)
    expect([missing(texts.toHtml(one.doc)), missing(texts.toHtml(two.doc)), missing(api.live.html)]).toEqual([[], [], []])
  })

  test('a state read while another server\'s HTML write is in flight loses nothing once Redis carries it', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    let land = () => {}
    let landing = false
    const one = server(htmlWrites(fields, async (write) => {
      landing = true
      await new Promise<void>(resolve => land = resolve)
      return write()
    }))
    await one.field.load('cookie')
    type(one.doc, ' typed')
    const saving = one.field.save('cookie')
    await vi.waitFor(() => expect(landing).toBe(true))
    const two = server(fields)
    await two.field.load('cookie')

    link(one.doc, two.doc)
    Y.applyUpdate(two.doc, Y.encodeStateAsUpdate(one.doc), REDIS)
    land()
    await saving
    type(two.doc, ' more')
    await two.field.save('cookie')

    expect([texts.toHtml(one.doc), texts.toHtml(two.doc), api.live.html]).toEqual(['<p>Start typed more</p>', '<p>Start typed more</p>', '<p>Start typed more</p>'])
  })

  test('a window that still holds typing whose HTML never landed brings it back to a server that loads the text after a crash', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const one = server(htmlWrites(fields, async () => {
      throw Object.assign(new Error('crashed'), { status: 503 })
    }))
    await one.field.load('cookie')
    const window = new Y.Doc()
    window.clientID = 7
    Y.applyUpdate(window, Y.encodeStateAsUpdate(one.doc))
    type(window, ' typed')
    Y.applyUpdate(one.doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(one.doc)))
    await expect(one.field.save('cookie')).rejects.toThrow('crashed')
    const two = server(fields)
    await two.field.load('cookie')
    const loaded = texts.toHtml(two.doc)

    Y.applyUpdate(two.doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(two.doc)))
    await two.field.save('cookie')

    expect([loaded, api.live.html]).toEqual(['<p>Start</p>', '<p>Start typed</p>'])
  })

  test('a save whose HTML never landed leaves every word whose HTML did to a server that loads the text after a crash', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    let crashing = false
    const one = server(htmlWrites(fields, async (write) => {
      if (crashing) {
        throw Object.assign(new Error('crashed'), { status: 503 })
      }
      return write()
    }))
    await one.field.load('cookie')
    type(one.doc, ' one')
    await one.field.save('cookie')
    type(one.doc, ' two')
    crashing = true
    await expect(one.field.save('cookie')).rejects.toThrow('crashed')
    const two = server(fields)

    await two.field.load('cookie')

    expect(texts.toHtml(two.doc)).toBe('<p>Start one</p>')
  })

  test('a save whose HTML never landed after a change from outside leaves that change, taken in, to a server that loads the text after a crash', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    let crashing = false
    const one = server(htmlWrites(fields, async (write) => {
      if (crashing) {
        throw Object.assign(new Error('crashed'), { status: 503 })
      }
      return write()
    }))
    await one.field.load('cookie')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    type(one.doc, ' two')
    crashing = true
    await expect(one.field.save('cookie')).rejects.toThrow('crashed')
    const doc = new Y.Doc()
    const outside: string[] = []
    const two = sharedOn(doc, LIVE, 'html', fields, texts, 'server', { outside: html => outside.push(html!) })

    await two.load('cookie')

    expect([texts.toHtml(doc), outside]).toEqual(['<p>Restored</p>', []])
  })

  test('typing that reaches the text after a save\'s state write and before its HTML lands, from someone then refused, does not come back to a server that loads the text after a crash', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    let land = () => {}
    let landing = false
    const one = server(htmlWrites(fields, async (write) => {
      landing = true
      await new Promise<void>(resolve => land = resolve)
      return write()
    }))
    await one.field.load('cookie')
    type(one.doc, ' typed')
    const saving = one.field.save('cookie')
    await vi.waitFor(() => expect(landing).toBe(true))
    typeAs(one.doc, 7, ' refused')
    land()
    await saving
    const two = server(fields)

    await two.field.load('cookie')

    expect(texts.toHtml(two.doc)).toBe('<p>Start typed</p>')
  })

  test('a refused save is tried again with the stored text, and typing is never dropped', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' typed')
    api.conflicts = 2

    await field.save('cookie')

    expect(api.live.html).toBe('<p>Start typed</p>')
  })
})

const DRAFT = '/_api/component/html_contents/1-draft'

function versionsApi({ live, draft }: { live: { html: string, version: number }, draft?: { html: string, version: number } }) {
  return createFakeCwaApi({ iri: LIVE, live, draft: draft && { iri: DRAFT, ...draft }, draftIri: (published, made) => made === 1 ? DRAFT : `${published}-draft-${made}` })
}

function versionText(fields: FieldApi, iri: string, windows: number[] = []) {
  const doc = new Y.Doc()
  const outside: string[] = []
  const moved: string[] = []
  const ended: EndedFor[][] = []
  const field = sharedOn(doc, iri, 'html', fields, texts, 'server', { windows: () => windows, outside: () => outside.push(texts.toHtml(doc)!), moved: to => moved.push(to), ended: typed => ended.push(typed) })
  return { doc, field, outside, moved, ended }
}

const entries = (api: FakeCwaApi['api']) => Object.keys(readRow(api.state?.state)).sort()
const entryHtml = (api: FakeCwaApi['api'], iri: string) => texts.toHtml(storedDoc(api.state!.state, iri))
const writesSince = (api: FakeCwaApi['api'], from: number) => api.requests.slice(from).filter(({ method }) => method !== 'GET').map(({ request }) => request)

function eraseAs(doc: Y.Doc, client: number, count: number) {
  const window = new Y.Doc()
  window.clientID = client
  Y.applyUpdate(window, Y.encodeStateAsUpdate(doc))
  const before = Y.encodeStateVector(window)
  const text = (window.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText
  text.delete(text.length - count, count)
  const update = Y.encodeStateAsUpdate(window, before)
  Y.applyUpdate(doc, update)
  setMine(statesOf.get(doc)!, { erased: [{ window: client, ds: encodeUpdate(Y.diffUpdate(update, Y.encodeStateVectorFromUpdate(update))) }] })
  window.destroy()
}

describe('a field\'s draft and its live version, each a shared text of its own', () => {
  test('save each into its own entry of the one state, and a refusal the other\'s save caused is read again keeping both, with nothing from outside', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    const draft = versionText(fields, DRAFT)
    await live.field.load('cookie')
    await draft.field.load('cookie')
    type(live.doc, ' L')
    type(draft.doc, ' D')

    await live.field.save('cookie')
    await draft.field.save('cookie')

    expect([api.live.html, api.draft?.html, entries(api), entryHtml(api, LIVE), entryHtml(api, DRAFT), live.outside, draft.outside]).toEqual(['<p>A L</p>', '<p>A D</p>', [LIVE, DRAFT], '<p>A L</p>', '<p>A D</p>', [], []])
  })

  test('the live text\'s first save makes the draft and hands the text on to it: the live text writes no HTML more, the draft\'s text starts from the live text\'s state with what reached it since, so a window\'s typing from the live text goes in once, and the live entry still loads as the live HTML, going on to the draft', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    await live.field.load('cookie')
    type(live.doc, ' B')

    const saved = await live.field.save('cookie')
    const window = new Y.Doc()
    Y.applyUpdate(window, Y.encodeStateAsUpdate(live.doc))
    type(window, ' C')
    type(live.doc, ' late')
    const from = api.requests.length
    await live.field.save('cookie')
    const after = writesSince(api, from).filter(request => !request.includes('collaboration_states'))
    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')
    Y.applyUpdate(draft.doc, Y.encodeStateAsUpdate(window))
    const again = versionText(fields, LIVE)
    await again.field.load('cookie')

    expect([saved['@id'], live.moved, after, api.draft?.html, ['<p>A B C late</p>', '<p>A B late C</p>'].includes(texts.toHtml(draft.doc)!), draft.outside, texts.toHtml(again.doc), again.outside, again.moved]).toEqual([DRAFT, [DRAFT], [], '<p>A B</p>', true, [], '<p>A</p>', [], [DRAFT]])
  })

  test('the live text hands on in one write of the state that names the draft and gives the draft its own entry at the draft\'s version, which the draft\'s text loads as its own, writing nothing', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    await live.field.load('cookie')
    type(live.doc, ' B')
    const from = api.requests.length

    await live.field.save('cookie')
    const writes = writesSince(api, from)
    const row = readRow(api.state?.state)
    const draft = versionText(fields, DRAFT)
    const loading = api.requests.length
    await draft.field.load('cookie')

    expect([writes.slice(writes.findIndex(request => !request.includes('collaboration_states')) + 1), row[LIVE]?.ledger.movedTo, row[DRAFT]?.ledger.at, entryHtml(api, DRAFT), writesSince(api, loading), texts.toHtml(draft.doc)]).toEqual([[writes.at(-1)], DRAFT, { iri: DRAFT, version: 1, html: '<p>A B</p>' }, '<p>A B</p>', [], '<p>A B</p>'])
  })

  test('typing that reaches the live text after it handed on, as someone leaves, is kept in its entry, which goes on naming the draft, and the draft\'s text takes it in once', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    await live.field.load('cookie')
    type(live.doc, ' B')
    await live.field.save('cookie')
    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')

    type(live.doc, ' late')
    await live.field.save('cookie')
    await draft.field.refresh('cookie')
    await draft.field.refresh('cookie')
    type(draft.doc, '!')
    await draft.field.save('cookie')

    expect([texts.toHtml(draft.doc), api.draft?.html, api.live.html, readRow(api.state?.state)[LIVE]?.ledger.movedTo]).toEqual(['<p>A B late!</p>', '<p>A B late!</p>', '<p>A</p>', DRAFT])
  })

  test('a live text loaded while its entry still names a draft that is there goes on to it, and one naming a draft since gone stays the live version\'s text', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const first = versionText(fields, LIVE)
    await first.field.load('cookie')
    type(first.doc, ' B')
    await first.field.save('cookie')
    const late = versionText(fields, LIVE)
    await late.field.load('cookie')
    api.publish()
    const after = versionText(fields, LIVE)
    await after.field.load('cookie')

    expect([late.moved, after.moved, after.field.finished()]).toEqual([[DRAFT], [], undefined])
  })

  test.each([false, true])('a live text whose draft was deleted opens again at its own last save, with none of the typing that went into the draft, and its next save carries none of it (state read again: %s)', async (readAgain) => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const first = versionText(fields, LIVE)
    await first.field.load('cookie')
    type(first.doc, ' B')
    await first.field.save('cookie')
    api.discard()

    const again = versionText(fields, LIVE)
    await again.field.load('cookie')
    const opened = texts.toHtml(again.doc)
    readAgain && await again.field.refresh('cookie')
    type(again.doc, ' C')
    await again.field.save('cookie')
    const next = versionText(fields, api.draft!.iri)
    await next.field.load('cookie')

    expect([opened, api.draft?.html, texts.toHtml(next.doc)]).toEqual(['<p>A</p>', '<p>A C</p>', '<p>A C</p>'])
  })

  test('a draft changed from outside before its text opens starts from the live text\'s save with that change, repeating none of it', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    await live.field.load('cookie')
    type(live.doc, ' B')
    await live.field.save('cookie')
    api.draft = { ...api.draft!, html: '<p>A B X</p>', version: 2 }

    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')

    expect(texts.toHtml(draft.doc)).toBe('<p>A B X</p>')
  })

  test('a draft with no entry of its own, whose HTML the live text\'s state does not show, takes its HTML as a change from outside, asking the window whose typing the live text never saved', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const failing = htmlWrites(fields, () => Promise.reject(Object.assign(new Error('down'), { statusCode: 503 })))
    const live = versionText(failing, LIVE)
    await live.field.load('cookie')
    typeAs(live.doc, 7, ' B')
    await live.field.save('cookie').catch(() => {})
    api.draft = { iri: DRAFT, html: '<p>A C</p>', version: 1 }

    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')

    expect([texts.toHtml(draft.doc), replacedIn(draft.doc)?.asked, replacedIn(draft.doc)?.htmls.map(({ html }) => html)]).toEqual(['<p>A C</p>', [7], ['<p>A B</p>']])
  })

  test('a draft with no entry of its own whose HTML is the live text\'s own save at its version starts from the live text\'s state, keeping typing since as unsaved and asking nobody', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const downAfterHtml: FieldApi = { ...fields, write: async (...args: Parameters<FieldApi['write']>) => {
      const answer = await fields.write(...args)
      'html' in args[3] && (api.down = true)
      return answer
    } }
    const saving = versionText(downAfterHtml, LIVE)
    const other = versionText(fields, LIVE)
    await saving.field.load('cookie')
    await other.field.load('cookie')
    type(saving.doc, ' B')
    await saving.field.save('cookie').catch(() => {})
    api.down = false
    typeAs(other.doc, 7, ' C')
    await other.field.save('cookie')

    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')

    expect([['<p>A B C</p>', '<p>A C B</p>'].includes(texts.toHtml(draft.doc)!), replacedIn(draft.doc), draft.outside, api.draft?.html]).toEqual([true, undefined, [], '<p>A B</p>'])
  })

  test('a live text with a question open about a change from outside makes no draft until it is answered, so Keep mine still puts the window\'s text back, then saves it into the draft', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE, [7])
    await live.field.load('cookie')
    typeAs(live.doc, 7, ' B')
    api.live = { html: '<p>A X</p>', version: 2 }
    await live.field.refresh('cookie')
    typeAs(live.doc, 8, ' late')

    await live.field.save('cookie')
    const before = [api.draft?.html, [...live.moved]]
    const kept = await live.field.keepMine('cookie', `${LIVE} 2`, [7])
    await live.field.save('cookie')

    expect([before, kept, api.draft?.html.includes(' B'), live.moved]).toEqual([[undefined, []], true, true, [DRAFT]])
  })

  test('typing that reaches the live text while its save makes the draft goes into the draft\'s entry unsaved, so a change from outside to the draft before its text opens asks the window that typed it', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(htmlWrites(fields, (write) => {
      typeAs(live.doc, 7, ' late')
      return write()
    }), LIVE)
    await live.field.load('cookie')
    type(live.doc, ' B')
    await live.field.save('cookie')
    api.draft = { ...api.draft!, html: '<p>A B X</p>', version: 2 }

    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')

    expect([texts.toHtml(draft.doc), replacedIn(draft.doc)?.asked, replacedIn(draft.doc)?.htmls.map(({ html }) => html)]).toEqual(['<p>A B X</p>', [7], ['<p>A B late</p>']])
  })

  test('the published version\'s own text beside a draft writes the published version, also when its read of it does not name the draft', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 }, draft: { html: '<p>D</p>', version: 1 } })
    const unnamed: FieldApi = { ...fields, resource: async (...args: Parameters<FieldApi['resource']>) => {
      const { draftResource: _draft, ...item } = await fields.resource(...args)
      return args[2]?.published ? item : { ...item, ...(_draft && { draftResource: _draft }) }
    } }
    const live = versionText(unnamed, LIVE)
    await live.field.load('cookie')
    type(live.doc, ' L')

    await live.field.save('cookie')

    expect([api.live.html, api.draft?.html, live.moved]).toEqual(['<p>A L</p>', '<p>D</p>', []])
  })

  test('a draft holding exactly the live text\'s own save starts from the live text\'s state as it is, so typing taken out since stays out and typing added since stays in', async () => {
    const { fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    await live.field.load('cookie')
    type(live.doc, ' B')
    await live.field.save('cookie')
    const text = (live.doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText
    text.delete(text.length - 2, 2)
    type(live.doc, ' C')
    await live.field.save('cookie')

    const draft = versionText(fields, DRAFT)
    await draft.field.load('cookie')

    expect(texts.toHtml(draft.doc)).toBe('<p>A C</p>')
  })

  test('a server linked to the one whose save made the draft hands its own windows on to the draft too', async () => {
    const { fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const [saving, other] = [versionText(fields, LIVE), versionText(fields, LIVE)]
    link(saving.doc, other.doc)
    await saving.field.load('cookie')
    await other.field.load('cookie')
    type(other.doc, ' B')

    await saving.field.save('cookie')

    expect([saving.moved, other.moved, other.field.unsaved()]).toEqual([[DRAFT], [DRAFT], false])
  })

  test('a live text that finds a draft made elsewhere since it loaded hands its windows on to it, and never writes the live version', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE)
    await live.field.load('cookie')
    api.draft = { iri: DRAFT, html: '<p>A X</p>', version: 1 }
    type(live.doc, ' B')

    await live.field.save('cookie')

    expect([live.moved, api.live, api.draft?.html]).toEqual([[DRAFT], { html: '<p>A</p>', version: 1 }, '<p>A X</p>'])
  })

  test('a publish ends the draft\'s text on its 404 and drops its entry, and the live text, loaded or loaded again, takes the published version in as a change from outside that asks nobody', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE, [3])
    const draft = versionText(fields, DRAFT, [7])
    await live.field.load('cookie')
    await draft.field.load('cookie')
    typeAs(draft.doc, 7, ' B')
    await draft.field.save('cookie')
    api.publish()

    await expect(draft.field.refresh('cookie')).rejects.toThrow(TextEnded)
    await live.field.refresh('cookie')
    const cold = versionText(fields, LIVE)
    await cold.field.load('cookie')

    expect([draft.ended, entries(api), texts.toHtml(live.doc), live.outside, replacedIn(live.doc), texts.toHtml(cold.doc)]).toEqual([[[]], [LIVE], '<p>A B</p>', ['<p>A B</p>'], undefined, '<p>A B</p>'])
  })

  test('a publish asks whoever typed in the live text beside the draft since its last save', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A D</p>', version: 1 } })
    const live = versionText(fields, LIVE, [3])
    await live.field.load('cookie')
    typeAs(live.doc, 3, ' L')
    api.publish()

    await live.field.refresh('cookie')

    expect([texts.toHtml(live.doc), replacedIn(live.doc)?.asked, replacedIn(live.doc)?.htmls]).toEqual(['<p>A D</p>', [3], [{ html: '<p>A L</p>', asked: [3] }]])
  })

  test('typing in the draft not yet saved when it is published elsewhere goes back only to the window that typed it', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const draft = versionText(fields, DRAFT, [7, 8])
    await draft.field.load('cookie')
    typeAs(draft.doc, 7, ' mine')
    api.publish()

    await expect(draft.field.refresh('cookie')).rejects.toThrow(TextEnded)

    expect(draft.ended).toEqual([[{ window: 7, mine: '<p>A mine</p>' }]])
  })

  test('deleting the draft ends its text and changes nothing in the live text, and loading the draft\'s text again never brings its words back', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const live = versionText(fields, LIVE, [3])
    const draft = versionText(fields, DRAFT, [7])
    await live.field.load('cookie')
    await draft.field.load('cookie')
    type(draft.doc, ' gone')
    await draft.field.save('cookie')
    api.discard()

    await expect(draft.field.refresh('cookie')).rejects.toThrow(TextEnded)
    await live.field.refresh('cookie')
    const cold = versionText(fields, DRAFT)

    await expect(cold.field.load('cookie')).rejects.toThrow(TextEnded)
    expect([live.outside, texts.toHtml(live.doc), replacedIn(live.doc), entries(api), api.state!.state.includes('gone')]).toEqual([[], '<p>A</p>', undefined, [LIVE], false])
  })

  test('a restore to the draft\'s last saved text, then a publish, applies the restore in the draft\'s text, then ends it, and sends the window that erased since its own text', async () => {
    const { api, fields } = versionsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const draft = versionText(fields, DRAFT, [7])
    await draft.field.load('cookie')
    typeAs(draft.doc, 7, ' B')
    await draft.field.save('cookie')
    eraseAs(draft.doc, 7, 2)
    api.draft = { iri: DRAFT, html: '<p>X</p>', version: 3 }
    api.draft = { iri: DRAFT, html: '<p>A B</p>', version: 4 }

    await draft.field.refresh('cookie')
    const restored = [texts.toHtml(draft.doc), draft.outside]
    api.publish()
    await expect(draft.field.refresh('cookie')).rejects.toThrow(TextEnded)

    expect([restored, draft.ended]).toEqual([['<p>A B</p>', ['<p>A B</p>']], [[{ window: 7, mine: '<p>A</p>' }]]])
  })
})

describe('the hash a shared text keeps with its state', () => {
  test('is the stored HTML\'s, whatever the IRIs and however many saves, and a server loading after them all takes nothing from outside', async () => {
    const long = `/_api/component/html_contents/${'0123456789abcdef'.repeat(12)}`
    const { api, fields } = fakeApi('<p>Start</p>', long)
    const one = { doc: new Y.Doc(), outside: [] as string[] }
    const field = sharedOn(one.doc, long, 'html', fields, texts, 'server', { outside: () => one.outside.push('outside') })
    await field.load('cookie')
    for (let save = 0; save < 40; save++) {
      type(one.doc, ` s${save}`)
      await field.save('cookie')
    }
    const other = { doc: new Y.Doc(), outside: [] as string[] }
    const again = sharedOn(other.doc, long, 'html', fields, texts, 'server', { outside: () => other.outside.push('outside') })

    await again.load('cookie')

    expect([api.state!.htmlHash, one.outside, other.outside, texts.toHtml(other.doc)]).toEqual([texts.hash(api.live.html), [], [], texts.toHtml(one.doc)])
  })

  test('a state the API refuses as invalid is a failure after one request, naming what was invalid, never a merge tried again', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    const requests: string[] = []
    const write = fields.write
    fields.write = async (cookie, iri, version, body) => {
      requests.push(iri === LIVE ? 'html' : 'state')
      if (iri !== LIVE) {
        throw Object.assign(new Error('422'), { response: { status: 422 }, data: { violations: [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] } })
      }
      return write(cookie, iri, version, body)
    }
    const state = fields.state
    fields.state = async (...args) => {
      requests.push('read state')
      return state(...args)
    }
    type(doc, ' typed')

    const failed = await field.save('cookie').catch((error: unknown) => error)

    expect([requests, (failed as { reason?: string }).reason]).toEqual([['state'], 'htmlHash: This value is too long. It should have 255 characters or less.'])
  })

  test('a save the API refuses as too large is not tried again later, while one that found the API down is', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    const write = fields.write
    let answer: unknown
    fields.write = async (cookie, iri, version, body) => {
      if (iri !== LIVE) {
        throw answer
      }
      return write(cookie, iri, version, body)
    }
    type(doc, ' typed')

    answer = Object.assign(new Error('422'), { response: { status: 422 }, data: { violations: [{ propertyPath: 'state', message: 'This value is too long. It should have 8388608 characters or less.' }] } })
    const tooLarge = await field.save('cookie').catch((error: unknown) => error)
    answer = Object.assign(new Error('503'), { response: { status: 503 } })
    const down = await field.save('cookie').catch((error: unknown) => error)

    expect([retried(tooLarge), retried(down)]).toEqual([false, true])
  })

  test('the stored version a text keeps is the last one only, however many it takes in, and kept apart from its document', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    for (let change = 0; change < 12; change++) {
      type(doc, ` t${change}`)
      await field.save('cookie')
      api.live = { html: `<p>Changed ${change}</p>`, version: api.live.version + 1 }
      await field.refresh('cookie')
    }

    expect([ledgerOf(recordsOf.get(doc)!), [...doc.share.keys()], replacedIn(doc)]).toEqual([{ at: { iri: LIVE, version: api.live.version, html: '<p>Changed 11</p>' }, claims: [], outside: expect.objectContaining({ id: `${LIVE} ${api.live.version}` }), basedOn: api.state!.version }, ['default'], undefined])
  })
})

describe('what a change from outside replaced', () => {
  test('is kept for the windows that typed since the last save once the state write that applies the change is stored, and is never written into the state', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1, 2, 3, 4])
    await field.load('cookie')
    typeAs(doc, 3, ' saved')
    await field.save('cookie')
    typeAs(doc, 1, ' one')
    typeAs(doc, 2, ' two')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    await field.refresh('cookie')

    const written = storedDoc(api.state!.state)
    expect([texts.toHtml(written), api.state!.state.includes('replaced'), texts.toHtml(doc), replacedIn(doc)]).toEqual([
      '<p>Restored</p>',
      false,
      '<p>Restored</p>',
      { id: `${LIVE} 3`, htmls: [{ html: '<p>Start saved one two</p>', asked: [1, 2] }], theirs: 'Restored', asked: [1, 2], by: expect.any(Number), until: expect.any(Number) },
    ])
  })

  function typeInSecond(doc: Y.Doc, client: number, words: string) {
    const window = new Y.Doc()
    window.clientID = client
    Y.applyUpdate(window, Y.encodeStateAsUpdate(doc))
    const text = (window.getXmlFragment(FIELD).get(1) as Y.XmlElement).get(0) as Y.XmlText
    text.insert(text.length, words)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(doc)))
  }

  test('is kept for a window whose server Redis could not reach while another server applied the change, once that server reads it', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    await one.field.load('cookie')
    await two.field.load('cookie')
    typeInSecond(two.doc, 2, ' mine')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')

    await two.field.save('cookie')

    expect([texts.toHtml(two.doc), replacedIn(two.doc)]).toEqual(['<p>Start</p>', { id: `${LIVE} 2`, htmls: [{ html: '<p>Start</p><p>Two mine</p>', asked: [2] }], theirs: 'Start', asked: [2], by: expect.any(Number), until: expect.any(Number) }])
  })

  test('is kept for a window whose server Redis could not reach while another server applied a change that only adds, once that server reads it', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    await one.field.load('cookie')
    await two.field.load('cookie')
    typeInSecond(two.doc, 2, ' mine')
    api.live = { html: '<p>Start</p><p>Two</p><p>Three</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')

    await two.field.save('cookie')

    expect([replacedIn(two.doc)?.htmls, replacedIn(two.doc)?.asked]).toEqual([[{ html: '<p>Start</p><p>Two mine</p>', asked: [2] }], [2]])
  })

  async function cutOffWhileApplied() {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    let cut = false
    const carry = (from: Y.Doc, to: Y.Doc) => from.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && !cut && Y.applyUpdate(to, update, REDIS))
    ;[[one.doc, two.doc], [two.doc, one.doc], [recordsOf.get(one.doc)!, recordsOf.get(two.doc)!], [recordsOf.get(two.doc)!, recordsOf.get(one.doc)!]].forEach(([from, to]) => carry(from!, to!))
    await one.field.load('cookie')
    await two.field.load('cookie')
    cut = true
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    typeInSecond(two.doc, 2, ' mine')
    return {
      two,
      text: () => {
        cut = false
        Y.applyUpdate(two.doc, Y.encodeStateAsUpdate(one.doc), REDIS)
      },
      records: () => Y.applyUpdate(recordsOf.get(two.doc)!, Y.encodeStateAsUpdate(recordsOf.get(one.doc)!), REDIS),
    }
  }

  const askedOnTwo = (two: { doc: Y.Doc }) => [texts.toHtml(two.doc), replacedIn(two.doc)?.htmls, replacedIn(two.doc)?.asked]
  const ASKED_ON_TWO = ['<p>Start</p>', [{ html: '<p>Start</p><p>Two mine</p>', asked: [2] }], [2]]

  test('is kept for a window that typed on a server cut off from Redis while another applied the change, once Redis is back, and for no other window', async () => {
    const { two, text, records } = await cutOffWhileApplied()

    two.field.redisBack()
    text()
    records()

    expect(askedOnTwo(two)).toEqual(ASKED_ON_TWO)
  })

  test('is kept for 2 minutes from when a server cut off from Redis for longer learns of it', async () => {
    const { two, text, records } = await cutOffWhileApplied()
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + 3 * 60_000)

    two.field.redisBack()
    text()
    records()
    await settle()

    expect(askedOnTwo(two)).toEqual(ASKED_ON_TWO)
  })

  test('is kept for a window on a server cut off from Redis when the records arrive before it hears Redis is back', async () => {
    const { two, text, records } = await cutOffWhileApplied()

    records()
    two.field.redisBack()
    text()

    expect(askedOnTwo(two)).toEqual(ASKED_ON_TWO)
  })

  test('is kept for a window on a server cut off from Redis however long the records take after Redis is back, until they are caught up', async () => {
    const { two, text, records } = await cutOffWhileApplied()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    two.field.redisBack()
    vi.advanceTimersByTime(10_000)
    vi.useRealTimers()

    text()
    records()

    expect(askedOnTwo(two)).toEqual(ASKED_ON_TWO)
  })

  test('is not kept by a server back on Redis whose records were caught up before the change\'s records arrived', async () => {
    const { two, text, records } = await cutOffWhileApplied()
    two.field.redisBack()
    two.field.caughtUp()

    text()
    records()

    expect(replacedIn(two.doc)).toBeUndefined()
  })

  test('is kept once for each server\'s windows when both ask, and Keep mine puts back the keeper\'s own text', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    linkRecords(one.doc, two.doc, REDIS)
    await one.field.load('cookie')
    await two.field.load('cookie')
    typeAs(one.doc, 1, ' one')
    typeInSecond(two.doc, 2, ' mine')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    await two.field.save('cookie')
    const replaced = replacedIn(two.doc)

    const kept = await two.field.keepMine('cookie', `${LIVE} 2`, [2])

    expect([replaced?.htmls, replaced?.asked, kept, texts.toHtml(two.doc)]).toEqual([[{ html: '<p>Start one</p><p>Two</p>', asked: [1] }, { html: '<p>Start</p><p>Two mine</p>', asked: [2] }], [1, 2], true, '<p>Start</p><p>Two mine</p>'])
  })

  async function bothAsked() {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    linkRecords(one.doc, two.doc, REDIS)
    await one.field.load('cookie')
    await two.field.load('cookie')
    typeAs(one.doc, 1, ' one')
    typeInSecond(two.doc, 2, ' mine')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    await two.field.save('cookie')
    return { one, two }
  }

  test('asked of both servers\' windows, lets the second keep its own text once the first kept theirs, and waits until it has answered', async () => {
    const { one, two } = await bothAsked()
    await one.field.keepMine('cookie', `${LIVE} 2`, [1])
    const [waitsForTwo, keptAgain] = [two.field.waiting(), await one.field.keepMine('cookie', `${LIVE} 2`, [1])]

    const kept = await two.field.keepMine('cookie', `${LIVE} 2`, [2])

    expect([waitsForTwo, keptAgain, kept, texts.toHtml(two.doc), two.field.waiting()]).toEqual([true, false, true, '<p>Start</p><p>Two mine</p>', false])
  })

  test('asked of both servers\' windows, puts back only the first\'s text when the second uses theirs', async () => {
    const { one, two } = await bothAsked()
    await one.field.keepMine('cookie', `${LIVE} 2`, [1])

    two.field.useTheirs(`${LIVE} 2`, 2)

    expect([two.field.waiting(), texts.toHtml(one.doc), await two.field.keepMine('cookie', `${LIVE} 2`, [2]), texts.toHtml(two.doc)]).toEqual([false, '<p>Start one</p><p>Two</p>', false, '<p>Start</p>'])
  })

  test('is not kept by a server that reads the change once its question has closed and the text was saved since', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    await one.field.load('cookie')
    await two.field.load('cookie')
    typeAs(one.doc, 1, ' one')
    typeInSecond(two.doc, 2, ' mine')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    one.field.useTheirs(`${LIVE} 2`, 1)
    typeAs(one.doc, 1, ' again')
    await one.field.save('cookie')

    await two.field.save('cookie')

    expect(replacedIn(two.doc)).toBeUndefined()
  })

  test('is not kept again by a server that reads the change for a window whose typing the applying server already held', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Two</p>')
    const [one, two] = [server(fields, [1]), server(fields, [2])]
    await one.field.load('cookie')
    await two.field.load('cookie')
    typeInSecond(two.doc, 2, ' mine')
    Y.applyUpdate(one.doc, Y.encodeStateAsUpdate(two.doc), REDIS)
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')

    await two.field.save('cookie')

    expect([texts.toHtml(two.doc), replacedIn(two.doc)]).toEqual(['<p>Start</p>', undefined])
  })

  test('is not kept when nobody typed since the last save', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1])
    await field.load('cookie')
    typeAs(doc, 1, ' saved')
    await field.save('cookie')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    await field.refresh('cookie')

    expect([texts.toHtml(doc), replacedIn(doc)]).toEqual(['<p>Restored</p>', undefined])
  })

  test('is put back as an edit when someone keeps theirs, and the next save stores it as a new version after the change from outside', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1])
    await field.load('cookie')
    typeAs(doc, 1, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    const edits: unknown[] = []
    doc.on('update', (_: Uint8Array, origin: unknown) => edits.push(origin))

    const kept = await field.keepMine('cookie', `${LIVE} 2`, [1], 'keeper')
    await field.save('cookie')

    expect([kept, edits[0], texts.toHtml(doc), api.live, replacedIn(doc)]).toEqual([true, 'keeper', '<p>Start typed</p>', { html: '<p>Start typed</p>', version: 3 }, undefined])
  })

  test('kept by someone refused before the next save does not come back to a server that loads the text after a crash', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1])
    await field.load('cookie')
    typeAs(doc, 1, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    await field.keepMine('cookie', `${LIVE} 2`, [1], 'keeper')
    const two = server(fields)

    await two.field.load('cookie')

    expect(texts.toHtml(two.doc)).toBe('<p>Restored</p>')
  })

  test('kept, then saved with an HTML write that never lands, does not come back to a server that loads the text after a crash', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    let crashing = false
    const crashy = htmlWrites(fields, async (write) => {
      if (crashing) {
        throw Object.assign(new Error('crashed'), { status: 503 })
      }
      return write()
    })
    const doc = new Y.Doc()
    const field = sharedOn(doc, LIVE, 'html', crashy, texts, 'server', { windows: () => [1] })
    await field.load('cookie')
    typeAs(doc, 1, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    await field.keepMine('cookie', `${LIVE} 2`, [1], 'keeper')
    crashing = true
    await expect(field.save('cookie')).rejects.toThrow('crashed')
    const two = server(fields)

    await two.field.load('cookie')

    expect(texts.toHtml(two.doc)).toBe('<p>Restored</p>')
  })

  test('is put back once: keeping theirs for a change already kept, or no longer the newest, changes nothing', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1, 2])
    await field.load('cookie')
    typeAs(doc, 1, ' one')
    api.live = { html: '<p>First</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    typeAs(doc, 2, ' two')
    api.live = { html: '<p>Second</p>', version: api.live.version + 1 }
    await field.refresh('cookie')

    const old = await field.keepMine('cookie', `${LIVE} 2`, [1])
    const kept = await field.keepMine('cookie', `${LIVE} 3`, [1])
    typeAs(doc, 1, ' after')
    const again = await field.keepMine('cookie', `${LIVE} 3`, [1])

    expect([old, kept, again, texts.toHtml(doc)]).toEqual([false, true, false, '<p>First two after</p>'])
  })

  test('several changes from outside in a row keep the text before the first while nobody types, and the text before the latest once someone has', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1, 2])
    await field.load('cookie')
    typeAs(doc, 1, ' one')
    api.live = { html: '<p>First</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    api.live = { html: '<p>Second</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    const quiet = replacedIn(doc)
    typeAs(doc, 2, ' two')
    api.live = { html: '<p>Third</p>', version: api.live.version + 1 }

    await field.refresh('cookie')

    expect([quiet, replacedIn(doc)]).toEqual([
      { id: `${LIVE} 3`, htmls: [{ html: '<p>Start one</p>', asked: [1] }], theirs: 'Second', asked: [1], by: expect.any(Number), until: expect.any(Number) },
      { id: `${LIVE} 4`, htmls: [{ html: '<p>Second two</p>', asked: [1, 2] }], theirs: 'Third', asked: [1, 2], by: expect.any(Number), until: expect.any(Number) },
    ])
  })

  test('stays for whoever has not answered when a later change from outside finds nobody else typed since the last save', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, [1, 2])
    await field.load('cookie')
    typeAs(doc, 1, ' one')
    api.live = { html: '<p>First</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    typeAs(doc, 2, ' two')
    await field.save('cookie')
    api.live = { html: '<p>Second</p>', version: api.live.version + 1 }

    await field.refresh('cookie')

    expect([texts.toHtml(doc), replacedIn(doc)]).toEqual(['<p>Second</p>', { id: `${LIVE} 2`, htmls: [{ html: '<p>Start one</p>', asked: [1] }], theirs: 'First', asked: [1], by: expect.any(Number), until: expect.any(Number) }])
  })

  test('is kept for a linked server\'s window that typed since the last save when a server loads the text fresh to apply the change, and keeping theirs puts those words back everywhere', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const bus = hub()
    const two = serverOnRedis(fields, bus, 'two', [2, 3])
    await two.field.load('cookie')
    typeAs(two.doc, 3, ' saved')
    await two.field.save('cookie')
    typeAs(two.doc, 2, ' b1 b2')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    const one = serverOnRedis(fields, bus, 'one')
    link(one.doc, two.doc)

    await one.field.load('cookie')
    const replaced = replacedIn(two.doc)
    const kept = await two.field.keepMine('cookie', `${LIVE} 3`, [2])
    await two.field.save('cookie')

    expect([replaced, kept, texts.toHtml(one.doc), texts.toHtml(two.doc), api.live.html]).toEqual([
      { id: `${LIVE} 3`, htmls: [{ html: '<p>Start saved b1 b2</p>', asked: [2] }], theirs: 'Restored', asked: [2], by: expect.any(Number), until: expect.any(Number) },
      true,
      '<p>Start saved b1 b2</p>',
      '<p>Start saved b1 b2</p>',
      '<p>Start saved b1 b2</p>',
    ])
  })

  test('is dropped by a server that loads it while no window asked is open on any server', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const one = server(fields, [1])
    await one.field.load('cookie')
    typeAs(one.doc, 1, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    await one.field.save('cookie')
    const restarted = server(fields)

    await restarted.field.load('cookie')

    expect([replacedIn(one.doc)?.asked, restarted.field.waiting(), replacedIn(restarted.doc), texts.toHtml(restarted.doc)]).toEqual([[1], false, undefined, '<p>Restored</p>'])
  })

  test('crosses to a linked server, and to a server that loads it while the window asked is open on another, where keeping theirs puts it back too', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const one = server(fields, [1])
    const linked = server(fields)
    await one.field.load('cookie')
    await linked.field.load('cookie')
    one.doc.on('update', (update: Uint8Array, origin: unknown) => origin !== 'redis' && Y.applyUpdate(linked.doc, update, 'redis'))
    linkRecords(one.doc, linked.doc, 'redis')
    typeAs(one.doc, 1, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    const restarted = server(fields, [], [1])
    Y.applyUpdate(recordsOf.get(restarted.doc)!, Y.encodeStateAsUpdate(recordsOf.get(linked.doc)!), 'redis')
    sendOwn(statesOf.get(one.doc)!, statesOf.get(restarted.doc)!)

    await restarted.field.load('cookie')
    const kept = await restarted.field.keepMine('cookie', `${LIVE} 2`, [1])

    expect([replacedIn(linked.doc)?.htmls[0]?.html, texts.toHtml(linked.doc), kept, texts.toHtml(restarted.doc)]).toEqual(['<p>Start typed</p>', '<p>Restored</p>', true, '<p>Start typed</p>'])
  })
})

describe('the question a change from outside asks', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  async function asked(windows = [1]) {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields, windows)
    await field.load('cookie')
    windows.forEach(window => typeAs(doc, window, ` w${window}`))
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    return { api, fields, doc, field }
  }

  test('makes the text wait from the moment it is asked until it is kept', async () => {
    const { doc, field } = await asked()
    const before = field.waiting()

    await field.keepMine('cookie', `${LIVE} 2`, [1])

    expect([before, field.waiting(), texts.toHtml(doc)]).toEqual([true, false, '<p>Start w1</p>'])
  })

  test('closes 2 minutes after it is asked when nobody answers, leaving the change from outside as it is', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { doc, field } = await asked()
    vi.advanceTimersByTime(ASKING_MS - 1)
    const before = field.waiting()

    vi.advanceTimersByTime(1)

    expect([before, field.waiting(), replacedIn(doc), texts.toHtml(doc), await field.keepMine('cookie', `${LIVE} 2`, [1])]).toEqual([true, false, undefined, '<p>Restored</p>', false])
  })

  test('a server that loads it after its 2 minutes closes it at once, and one that loads it sooner while the window asked is open on another closes it on time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { fields, field, doc } = await asked()
    await field.save('cookie')
    const records = Y.encodeStateAsUpdate(recordsOf.get(doc)!)
    vi.advanceTimersByTime(ASKING_MS / 2)
    const sooner = server(fields, [], [1])
    Y.applyUpdate(recordsOf.get(sooner.doc)!, records, 'redis')
    sendOwn(statesOf.get(doc)!, statesOf.get(sooner.doc)!)
    await sooner.field.load('cookie')
    const soonerWaits = sooner.field.waiting()
    linkRecords(doc, sooner.doc, 'redis')
    vi.advanceTimersByTime(ASKING_MS / 2)
    const later = server(fields)
    Y.applyUpdate(recordsOf.get(later.doc)!, records, 'redis')
    await later.field.load('cookie')

    expect([soonerWaits, sooner.field.waiting(), later.field.waiting()]).toEqual([true, false, false])
  })

  test('is closed at its 2 minutes only by the server that asked, while the asker\'s state is there, and by another on its own clock once it is gone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const { api, fields } = fakeApi('<p>Start</p>')
    const [one, two] = [server(fields, [1]), server(fields, [], [1])]
    await one.field.load('cookie')
    await two.field.load('cookie')
    const carry = { records: true, states: true }
    const [asking, other] = [statesOf.get(one.doc)!, statesOf.get(two.doc)!]
    recordsOf.get(one.doc)!.on('update', (update: Uint8Array) => carry.records && Y.applyUpdate(recordsOf.get(two.doc)!, update, REDIS))
    asking.on('update', () => carry.states && sendOwn(asking, other))
    sendOwn(asking, other)
    Y.applyUpdate(recordsOf.get(two.doc)!, Y.encodeStateAsUpdate(recordsOf.get(one.doc)!), REDIS)
    typeAs(one.doc, 1, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await one.field.refresh('cookie')
    const asked = two.field.waiting()
    carry.records = false

    vi.advanceTimersByTime(ASKING_MS)
    const onTime = [one.field.waiting(), two.field.waiting()]
    carry.states = false
    vi.advanceTimersByTime(33_000)

    expect([asked, onTime, two.field.waiting()]).toEqual([true, [false, true], false])
  })

  async function askedOnAnother() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const { api, fields } = fakeApi('<p>Start</p>')
    const asker = server(fields, [], [2])
    const other = server(fields, [2])
    await asker.field.load('cookie')
    await other.field.load('cookie')
    link(asker.doc, other.doc)
    typeAs(other.doc, 2, ' mine')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    await asker.field.refresh('cookie')
    const unload = () => {
      leave(statesOf.get(asker.doc)!)
      recordsOf.get(asker.doc)!.destroy()
    }
    return { fields, asker, other, unload }
  }

  test('stays open for a window on another server after the asking server unloads, so Keep mine there still puts their text back', async () => {
    const { other, unload } = await askedOnAnother()
    vi.advanceTimersByTime(10_000)
    unload()
    vi.advanceTimersByTime(50_000)

    expect([await other.field.keepMine('cookie', `${LIVE} 2`, [2]), texts.toHtml(other.doc)]).toEqual([true, '<p>Start mine</p>'])
  })

  test('stays open on a server that loads it without hearing the asking server, so Keep mine elsewhere still puts the text back', async () => {
    const { fields, other } = await askedOnAnother()
    vi.advanceTimersByTime(10_000)
    const loading = server(fields, [], [2])
    linkRecords(other.doc, loading.doc, 'loading')
    await loading.field.load('cookie')
    vi.advanceTimersByTime(50_000)

    expect([loading.field.waiting(), await other.field.keepMine('cookie', `${LIVE} 2`, [2]), texts.toHtml(other.doc)]).toEqual([true, true, '<p>Start mine</p>'])
  })

  test('closes at its 2 minutes on another server when nobody answers after the asking server unloads', async () => {
    const { other, unload } = await askedOnAnother()
    vi.advanceTimersByTime(10_000)
    unload()
    vi.advanceTimersByTime(ASKING_MS - 10_001)
    const before = other.field.waiting()
    vi.advanceTimersByTime(1)

    expect([before, other.field.waiting(), replacedIn(other.doc)]).toEqual([true, false, undefined])
  })

  test('closes once every window asked loaded the new version, and stays while one has not', async () => {
    const { doc, field } = await asked([1, 2])

    const first = field.useTheirs(`${LIVE} 2`, 1)
    const once = [field.waiting(), replacedIn(doc)?.answered]
    const stranger = field.useTheirs(`${LIVE} 2`, 3)
    const stale = field.useTheirs(`${LIVE} 1`, 2)
    const last = field.useTheirs(`${LIVE} 2`, 2)

    expect([first, once, stranger, stale, last, field.waiting(), replacedIn(doc), texts.toHtml(doc)]).toEqual([true, [true, [1]], false, false, true, false, undefined, '<p>Restored</p>'])
  })
})

describe('a text while its server applies a change from outside', () => {
  async function onOneBus(fields: FieldApi) {
    const bus = lossyHub()
    const [one, two] = [server(fields, [1]), server(fields, [], [1])]
    one.doc.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && Y.applyUpdate(two.doc, update, REDIS))
    ;[one, two].forEach(({ doc }, at) => createRecordsLink(bus.busFor(`${at}`), `${at}`, REDIS).link('text', recordsOf.get(doc)!, statesOf.get(doc)!))
    await one.field.load('cookie')
    await two.field.load('cookie')
    return [one, two] as const
  }

  test('a linked server never reads the text as free between the asking server applying a change from outside and its question', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const [one, two] = await onOneBus(fields)
    typeAs(one.doc, 1, ' typed')
    const seen: boolean[] = []
    const look = () => seen.push(two.field.waiting())
    recordsOf.get(two.doc)!.on('update', look)
    statesOf.get(two.doc)!.on('change', look)
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    await one.field.refresh('cookie')
    await settle()

    expect([seen.includes(true), seen.slice(seen.indexOf(true)).includes(false), replacedIn(two.doc)?.theirs]).toEqual([true, false, 'Restored'])
  })

  test('a linked server hears the record of a save before the saving server stops saving', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const [one, two] = await onOneBus(fields)
    typeAs(one.doc, 1, ' typed')
    const states = statesOf.get(two.doc)!
    const savingThere = () => [...states.getStates()].some(([client, state]) => client !== states.clientID && state.saving)
    let was = false
    const heard: (number | undefined)[] = []
    states.on('change', () => {
      was && !savingThere() && heard.push(ledgerOf(recordsOf.get(two.doc)!).basedOn)
      was = savingThere()
    })

    await whileSaving(statesOf.get(one.doc)!, () => one.field.save('cookie'))
    await settle()

    expect(heard).toEqual([ledgerOf(recordsOf.get(one.doc)!).basedOn])
  })

  test('makes windows on a linked server read-only before the change\'s text arrives there, and lets them type once it is applied', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const bus = hub()
    const [one, two] = [server(fields), server(fields)]
    for (const [from, to] of [[one.doc, two.doc], [two.doc, one.doc]] as const) {
      from.on('update', (update: Uint8Array, origin: unknown) => origin !== REDIS && setTimeout(() => Y.applyUpdate(to, update, REDIS), 10))
    }
    const links = [createRecordsLink(bus.busFor(10), 'one', REDIS), createRecordsLink(bus.busFor(10), 'two', REDIS)]
    links[0]!.link('text', recordsOf.get(one.doc)!, statesOf.get(one.doc)!)
    links[1]!.link('text', recordsOf.get(two.doc)!, statesOf.get(two.doc)!)
    await one.field.load('cookie')
    await two.field.load('cookie')
    const before: boolean[] = []
    const waitsThere = () => waitsIn(recordsOf.get(two.doc)!, statesOf.get(two.doc)!)
    recordsOf.get(two.doc)!.on('update', () => texts.toHtml(two.doc) === '<p>Start</p>' && before.push(waitsThere()))
    statesOf.get(two.doc)!.on('change', () => texts.toHtml(two.doc) === '<p>Start</p>' && before.push(waitsThere()))
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    await one.field.refresh('cookie')
    await vi.waitFor(() => expect(texts.toHtml(two.doc)).toBe('<p>Restored</p>'))
    await vi.waitFor(() => expect(waitsThere()).toBe(false))

    expect(before.includes(true)).toBe(true)
  })

  test('waits from before it asks the linked servers until the change is applied, and typing sent meanwhile is taken out, neither merged nor saved', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const doc = new Y.Doc()
    let caughtUp = () => {}
    const asking = { on: false }
    const field = sharedOn(doc, LIVE, 'html', fields, texts, 'server', { windows: () => [], catchUp: () => {
      asking.on = true
      return new Promise<number[]>(resolve => caughtUp = () => resolve([]))
    } })
    const typing = createTyping<Y.Doc>()
    await field.load('cookie')
    typing.watch(doc, field.waiting)
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    const refreshed = field.refresh('cookie')
    await vi.waitFor(() => expect(asking.on).toBe(true))
    const during = field.waiting()
    doc.transact(() => type(doc, ' typed'), { source: 'connection', connection: { context: { key: 'b' } } })
    const typed = texts.toHtml(doc)
    caughtUp()
    await refreshed
    const written = api.state!.state.includes('applying')
    await field.save('cookie')

    expect([during, typed, written, field.waiting(), texts.toHtml(doc), typing.typed(doc), api.live.html]).toEqual([true, '<p>Start</p>', false, false, '<p>Restored</p>', [], '<p>Restored</p>'])
  })

  test('a window whose only typing since the last save was taken out meanwhile is not asked, and the text stops waiting once the change is applied', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const doc = new Y.Doc()
    let caughtUp = () => {}
    const asking = { on: false }
    const field = sharedOn(doc, LIVE, 'html', fields, texts, 'server', { windows: () => [7], catchUp: () => {
      asking.on = true
      return new Promise<number[]>(resolve => caughtUp = () => resolve([]))
    } })
    const typing = createTyping<Y.Doc>()
    await field.load('cookie')
    typing.watch(doc, field.waiting)
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    const refreshed = field.refresh('cookie')
    await vi.waitFor(() => expect(asking.on).toBe(true))
    const window = new Y.Doc()
    window.clientID = 7
    Y.applyUpdate(window, Y.encodeStateAsUpdate(doc))
    type(window, ' typed')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(doc)), { source: 'connection', connection: { context: { key: 'b' } } })
    caughtUp()
    await refreshed

    expect([replacedIn(doc), field.waiting(), texts.toHtml(doc)]).toEqual([undefined, false, '<p>Restored</p>'])
  })

  test('a window that leaves while a change from outside is being written is not asked, so the text stops waiting once the change is applied', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    let written = () => {}
    let writing = false
    const gated = { ...fields, write: async (...args: Parameters<FieldApi['write']>) => {
      if ('state' in args[3] && api.live.html === '<p>Restored</p>') {
        writing = true
        await new Promise<void>(resolve => written = resolve)
      }
      return fields.write(...args)
    } }
    const doc = new Y.Doc()
    const windows = [7]
    const field = sharedOn(doc, LIVE, 'html', gated, texts, 'server', { windows: () => [...windows], catchUp: async () => [] })
    await field.load('cookie')
    typeAs(doc, 7, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    const refreshed = field.refresh('cookie')
    await vi.waitFor(() => expect(writing).toBe(true))
    windows.splice(0)
    field.left([7])
    written()
    await refreshed

    expect([replacedIn(doc), field.waiting(), texts.toHtml(doc)]).toEqual([undefined, false, '<p>Restored</p>'])
  })

  function gatedWrites(fields: FieldApi, api: FakeCwaApi['api']) {
    const gate = { writing: false, written: () => {} }
    const write = async (...args: Parameters<FieldApi['write']>) => {
      if ('state' in args[3] && api.live.html.startsWith('<p>Restored')) {
        gate.writing = true
        await new Promise<void>(resolve => gate.written = resolve)
        gate.writing = false
      }
      return fields.write(...args)
    }
    return { gate, gated: { ...fields, write } }
  }

  test('asks nobody about typing that reaches the applying server while it writes the change, which the change does not replace', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { gate, gated } = gatedWrites(fields, api)
    const { doc, field } = server(gated, [1])
    await field.load('cookie')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    const refreshed = field.refresh('cookie')
    await vi.waitFor(() => expect(gate.writing).toBe(true))

    typeAs(doc, 1, ' typed')
    gate.written()
    await refreshed

    expect([texts.toHtml(doc)?.includes('typed'), replacedIn(doc)]).toEqual([true, undefined])
  })

  async function leavingLinked({ onOne = [] as number[], elsewhereOfTwo = [] as number[] } = {}) {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { gate, gated } = gatedWrites(fields, api)
    const seenOnTwo = [7]
    const one = server(gated, onOne, [7])
    const two = { doc: new Y.Doc() }
    const twoField = sharedOn(two.doc, LIVE, 'html', gated, texts, 'server', { windows: () => [...seenOnTwo], catchUp: async () => elsewhereOfTwo })
    link(one.doc, two.doc)
    await one.field.load('cookie')
    await twoField.load('cookie')
    const restore = async (html: string, during: () => void = () => {}) => {
      api.live = { html, version: api.live.version + 1 }
      const refreshed = one.field.refresh('cookie')
      await vi.waitFor(() => expect(gate.writing).toBe(true))
      during()
      gate.written()
      await refreshed
      await settle()
    }
    const leaves = (stillSeen = false) => {
      stillSeen || seenOnTwo.splice(0)
      twoField.left([7])
    }
    return { api, one, two: { ...two, field: twoField }, restore, leaves }
  }

  test('a window that leaves a linked server while another server writes a change from outside is not left asked, so the text stops waiting once it is applied', async () => {
    const { one, two, restore, leaves } = await leavingLinked()
    typeAs(two.doc, 7, ' typed')

    await restore('<p>Restored</p>', leaves)

    expect([replacedIn(one.doc), one.field.waiting(), two.field.waiting()]).toEqual([undefined, false, false])
  })

  test('a window that leaves a linked server while another server writes a change from outside, and is open on a third, is still asked', async () => {
    const { two, restore, leaves } = await leavingLinked({ elsewhereOfTwo: [7] })
    typeAs(two.doc, 7, ' typed')

    await restore('<p>Restored</p>', leaves)

    expect([replacedIn(two.doc)?.asked, replacedIn(two.doc)?.answered]).toEqual([[7], undefined])
  })

  test('a window that leaves a linked server while another server writes a change from outside, and is open on it again, is still asked', async () => {
    const { two, restore, leaves } = await leavingLinked()
    typeAs(two.doc, 7, ' typed')

    await restore('<p>Restored</p>', () => leaves(true))

    expect([replacedIn(two.doc)?.asked, replacedIn(two.doc)?.answered]).toEqual([[7], undefined])
  })

  test('a window that leaves a linked server while a second change from outside is written, as someone answers an older question, is not left asked by the second', async () => {
    const { one, two, restore, leaves } = await leavingLinked({ onOne: [1, 2] })
    typeAs(one.doc, 1, ' one')
    typeAs(one.doc, 2, ' two')
    await restore('<p>Restored</p>')
    const older = replacedIn(one.doc)!.id
    typeAs(two.doc, 7, ' typed')

    await restore('<p>Restored again</p>', () => {
      leaves()
      one.field.useTheirs(older, 1)
    })

    const replaced = replacedIn(two.doc)
    expect([replaced?.id !== older, replaced?.asked.includes(7), replaced?.answered?.includes(7)]).toEqual([true, true, true])
  })

  test('a window that left while a change from outside that asked nobody was applied is still asked by a later question', async () => {
    const { one, two, restore, leaves } = await leavingLinked()
    await restore('<p>Restored</p>', leaves)
    typeAs(one.doc, 7, ' typed')

    await restore('<p>Restored again</p>')

    expect([replacedIn(two.doc)?.asked, replacedIn(two.doc)?.answered]).toEqual([[7], undefined])
  })

  test('a window that leaves a linked server after it answered a catch-up for the change, before it hears the change is being applied, is not left asked', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { gate, gated } = gatedWrites(fields, api)
    const [peers, slow] = [hub(), hub()]
    const one = { doc: new Document('text') }
    const two = { doc: new Document('text') }
    two.doc.awareness.states.set(7, {})
    const answering = { field: undefined as undefined | ReturnType<typeof sharedOn> }
    const catchUps = [createCatchUp(peers.busFor(), '1', () => one.doc, REDIS), createCatchUp(peers.busFor(), '2', () => two.doc, REDIS, CATCH_UP_MS, () => answering.field?.answeredCatchUp())]
    const [oneField, twoField] = [one, two].map(({ doc }, at) => sharedOn(doc, LIVE, 'html', gated, texts, 'server', { windows: () => [...doc.awareness.getStates().keys()], catchUp: () => catchUps[at]!('text', doc) }))
    answering.field = twoField
    ;[one, two].forEach(({ doc }, at) => createRecordsLink(slow.busFor(150), `${at}`, REDIS).link('text', recordsOf.get(doc)!, statesOf.get(doc)!))
    await oneField!.load('cookie')
    await twoField!.load('cookie')
    typeAs(two.doc, 7, ' typed')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }
    const refreshed = oneField!.refresh('cookie')
    await vi.waitFor(() => expect(gate.writing).toBe(true))

    two.doc.awareness.states.delete(7)
    twoField!.left([7])
    gate.written()
    await refreshed
    await new Promise(resolve => setTimeout(resolve, 600))

    const replaced = replacedIn(two.doc)
    expect(!replaced || replaced.answered?.includes(7)).toBe(true)
  })

  test('a server drops from what it shares the erasing of its windows that another server saved', async () => {
    const { fields } = fakeApi('<p>Start more words</p>')
    const [one, two] = linkedServers(fields)
    await one.field.load('cookie')
    await two.field.load('cookie')
    const window = new Y.Doc()
    window.clientID = 7
    Y.applyUpdate(window, Y.encodeStateAsUpdate(two.doc))
    const before = Y.encodeStateVector(window)
    ;((window.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(10, 6)
    const update = Y.encodeStateAsUpdate(window, before)
    Y.applyUpdate(two.doc, update)
    setMine(statesOf.get(two.doc)!, { erased: [{ window: 7, ds: encodeUpdate(Y.diffUpdate(update, Y.encodeStateVectorFromUpdate(update))) }] })

    await one.field.save('cookie')

    expect(mineOf(statesOf.get(two.doc)!).erased).toEqual([])
  })

  test('a window whose erasing another server already saved is not asked, while one whose erasing is unsaved is', async () => {
    const { api, fields } = fakeApi('<p>Start more words</p>')
    const [one, two] = [server(fields, [], [7, 8]), server(fields)]
    link(one.doc, two.doc)
    await one.field.load('cookie')
    await two.field.load('cookie')
    const erase = (client: number, at: number, length: number) => {
      const window = new Y.Doc()
      window.clientID = client
      Y.applyUpdate(window, Y.encodeStateAsUpdate(two.doc))
      const before = Y.encodeStateVector(window)
      ;((window.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(at, length)
      const update = Y.encodeStateAsUpdate(window, before)
      Y.applyUpdate(two.doc, update)
      return { window: client, ds: encodeUpdate(Y.diffUpdate(update, Y.encodeStateVectorFromUpdate(update))) }
    }
    const saved = erase(7, 10, 6)
    await one.field.save('cookie')
    const unsaved = erase(8, 5, 5)
    setMine(statesOf.get(two.doc)!, { erased: [saved, unsaved] })
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    await one.field.refresh('cookie')

    expect(replacedIn(one.doc)?.asked).toEqual([8])
  })

  test('stops waiting when applying the change fails', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const doc = new Y.Doc()
    const field = sharedOn(doc, LIVE, 'html', fields, texts, 'server', { catchUp: async () => {
      throw new Error('Redis gone')
    } })
    await field.load('cookie')
    api.live = { html: '<p>Restored</p>', version: api.live.version + 1 }

    await expect(field.refresh('cookie')).rejects.toThrow('Redis gone')

    expect(field.waiting()).toBe(false)
  })
})

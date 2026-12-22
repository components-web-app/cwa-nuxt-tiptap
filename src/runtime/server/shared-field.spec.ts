import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { Document } from '@hocuspocus/server'
import { createSharedField } from './shared-field'
import type { FieldApi } from './shared-field'
import { createTexts } from './text'
import { FIELD } from './y-document'
import { invalidState } from '../../../test/utils/collaboration-state'

const LIVE = '/_api/component/html_contents/1'
const texts = createTexts([])

function fakeApi(html: string, at = LIVE) {
  const api = {
    live: { html, version: 1 },
    state: undefined as undefined | { state: string, htmlHash: string, version: number },
    writes: [] as string[],
    refuseNext: 0,
  }
  const item = () => ({ '@id': at, 'html': api.live.html, '_metadata': { version: api.live.version } })
  const stateItem = () => api.state && { '@id': '/_api/_/collaboration_states/1', 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
  const refused = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status }, data })
  const fields: FieldApi = {
    resource: async () => item(),
    async write(_cookie, iri, version, body) {
      if (iri === at) {
        if (api.refuseNext && api.refuseNext--) {
          throw refused(412)
        }
        if (version !== api.live.version) {
          throw refused(412)
        }
        api.live = { html: body.html as string, version: api.live.version + 1 }
        api.writes.push(api.live.html)
        return item()
      }
      const invalid = invalidState(body)
      if (invalid) {
        throw invalid
      }
      if (version !== api.state!.version) {
        throw refused(412, stateItem())
      }
      api.state = { ...(body as { state: string, htmlHash: string }), version: api.state!.version + 1 }
      return stateItem()!
    },
    state: async () => stateItem(),
    async createState(_cookie, _iri, field, body) {
      const invalid = invalidState(body, field)
      if (invalid) {
        throw invalid
      }
      if (api.state) {
        throw refused(422)
      }
      api.state = { ...(body as { state: string, htmlHash: string }), version: 1 }
      return stateItem()!
    },
  }
  return { api, fields }
}

function server(fields: FieldApi) {
  const doc = new Y.Doc()
  return { doc, field: createSharedField(doc, LIVE, 'html', fields, texts, 'server') }
}

function type(doc: Y.Doc, words: string) {
  const paragraph = doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
  const text = paragraph.get(0) as Y.XmlText
  text.insert(text.length, words)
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
    const field = createSharedField(doc, LIVE, 'html', fields, texts, 'server')
    await field.load('user=admin')
    type(doc, ' Removedword')
    const text = (doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText
    text.delete(5, ' Removedword'.length)
    await field.save('user=admin')

    const state = Buffer.from(api.state!.state, 'base64').toString('latin1')
    expect([state.includes('Removedword'), state.includes('Start'), api.live.html]).toEqual([false, true, '<p>Start</p>'])
  })

  test('a save with nothing new answers with the resource as last read', async () => {
    const { fields } = fakeApi('<p>Start</p>')
    const { field } = server(fields)
    await field.load('cookie')

    expect(await field.save('cookie')).toEqual({ '@id': LIVE, 'html': '<p>Start</p>', '_metadata': { version: 1 } })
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

  test('a change made outside, such as a restore, is merged in and stays', async () => {
    const { api, fields } = fakeApi('<p>Start</p><p>Second</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    await field.save('cookie')
    api.live = { html: '<p>Start</p><p>Outside</p>', version: api.live.version + 1 }

    await field.refresh('cookie')
    await field.save('cookie')

    expect([texts.toHtml(doc), api.live.html]).toEqual(['<p>Start</p><p>Outside</p>', '<p>Start</p><p>Outside</p>'])
  })

  test('restoring text the shared document saved earlier is a change from outside, and is merged in', async () => {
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

  test('a save refused by a change from outside keeps its typing, also after a version that changed nothing was taken in', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    api.live = { html: '<p>Start</p>', version: api.live.version + 1 }
    await field.refresh('cookie')
    type(doc, ' typed')
    api.live = { html: '<p>Start other</p>', version: api.live.version + 1 }

    await field.save('cookie')

    expect([texts.toHtml(doc), api.live.html]).toEqual(['<p>Start typed other</p>', '<p>Start typed other</p>'])
  })

  test('a server loading while another\'s save is refused by a change from outside keeps that save\'s typing when it takes the change in', async () => {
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
      }
      return write(cookie, iri, version, body)
    }

    await one.field.save('cookie')

    const words = (html: string | null) => ['typed', 'other'].map(word => (html ?? '').split(word).length - 1)
    expect([words(texts.toHtml(one.doc)), words(texts.toHtml(two.doc)), words(api.live.html)]).toEqual([[1, 1], [1, 1], [1, 1]])
  })

  test('a server whose document showed a version only because it had not yet received an older change taken in takes that version in before it saves', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const oneApi = { ...fields }
    const one = server(oneApi)
    const two = server(fields)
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
    type(two.doc, ' typed')

    await two.field.save('cookie')

    expect([api.live.html, texts.toHtml(two.doc)]).toEqual(['<p>Start typed</p>', '<p>Start typed</p>'])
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

  test('a refused save is tried again with the stored text, and typing is never dropped', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    type(doc, ' typed')
    api.refuseNext = 2

    await field.save('cookie')

    expect(api.live.html).toBe('<p>Start typed</p>')
  })
})

const DRAFT = '/_api/component/html_contents/1-draft'

function draftsApi({ live, draft }: { live: { html: string, version: number }, draft?: { html: string, version: number } }) {
  const api = {
    live,
    draft,
    state: undefined as undefined | { state: string, htmlHash: string, version: number },
    patched: [] as string[],
    publish() {
      api.live = { html: api.draft!.html, version: api.live.version + 1 }
      api.draft = undefined
    },
  }
  const itemOf = (iri: string, at: { html: string, version: number }) => ({ '@id': iri, 'html': at.html, '_metadata': { version: at.version } })
  const stateItem = () => api.state && { '@id': '/_api/_/collaboration_states/1', 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
  const refused = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status }, data })
  const fields: FieldApi = {
    resource: async () => api.draft ? itemOf(DRAFT, api.draft) : itemOf(LIVE, api.live),
    async write(_cookie, iri, version, body) {
      if (iri === DRAFT || iri === LIVE) {
        api.patched.push(iri)
        const at = iri === DRAFT ? api.draft : api.live
        if (!at) {
          throw refused(404)
        }
        if (version !== at.version) {
          throw refused(412)
        }
        Object.assign(at, { html: body.html as string, version: at.version + 1 })
        return itemOf(iri, at)
      }
      const invalid = invalidState(body)
      if (invalid) {
        throw invalid
      }
      if (version !== api.state!.version) {
        throw refused(412, stateItem())
      }
      api.state = { ...(body as { state: string, htmlHash: string }), version: api.state!.version + 1 }
      return stateItem()!
    },
    state: async () => stateItem(),
    async createState(_cookie, _iri, field, body) {
      const invalid = invalidState(body, field)
      if (invalid) {
        throw invalid
      }
      if (api.state) {
        throw refused(422)
      }
      api.state = { ...(body as { state: string, htmlHash: string }), version: 1 }
      return stateItem()!
    },
  }
  return { api, fields }
}

function serverWatching(fields: FieldApi) {
  const doc = new Y.Doc()
  const outside: string[] = []
  return { doc, outside, field: createSharedField(doc, LIVE, 'html', fields, texts, 'server', { outside: () => outside.push(texts.toHtml(doc)!) }) }
}

describe('a field\'s shared text kept in a draft', () => {
  test('a fresh load beside a draft takes the draft as stored, changes nothing from outside, and saves into the draft', async () => {
    const { api, fields } = draftsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const first = serverWatching(fields)
    await first.field.load('cookie')
    type(first.doc, ' B')
    await first.field.save('cookie')
    const { doc, outside, field } = serverWatching(fields)

    await field.load('cookie')
    type(doc, ' C')
    await field.save('cookie')

    expect([texts.toHtml(doc), outside, api.patched, api.live.html]).toEqual(['<p>A B C</p>', [], [DRAFT, DRAFT], '<p>A</p>'])
  })

  test('after the draft is published, a save keeps every word typed since the draft was last saved', async () => {
    const { api, fields } = draftsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const { doc, outside, field } = serverWatching(fields)
    await field.load('cookie')
    type(doc, ' B')
    await field.save('cookie')
    type(doc, ' C')
    api.publish()

    await field.save('cookie')

    expect([texts.toHtml(doc), outside, api.live.html]).toEqual(['<p>A B C</p>', [], '<p>A B C</p>'])
  })

  test('after the draft is published, another server that last knew the draft before it was saved keeps every word typed since', async () => {
    const { api, fields } = draftsApi({ live: { html: '<p>A</p>', version: 5 }, draft: { html: '<p>A</p>', version: 1 } })
    const saving = serverWatching(fields)
    const other = serverWatching(fields)
    await saving.field.load('cookie')
    await other.field.load('cookie')
    type(saving.doc, ' B')
    await saving.field.save('cookie')
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(saving.doc), 'redis')
    type(other.doc, ' C')
    api.publish()

    await other.field.save('cookie')

    expect([texts.toHtml(other.doc), other.outside, api.live.html]).toEqual(['<p>A B C</p>', [], '<p>A B C</p>'])
  })
})

describe('a text two servers hold while its draft is replaced', () => {
  const GONE = '/_api/component/html_contents/a307ab5d'
  const NEW = '/_api/component/html_contents/6ed1f4cd'

  function replacedDraftApi() {
    const api = {
      live: { html: '<p>Start</p>', version: 16 },
      drafts: new Map<string, { html: string, version: number }>([[GONE, { html: '<p>Start</p>', version: 46 }]]),
      current: GONE as string | undefined,
      state: undefined as undefined | { state: string, htmlHash: string, version: number },
      patched: [] as string[],
    }
    const itemOf = (iri: string, at: { html: string, version: number }) => ({ '@id': iri, 'html': at.html, '_metadata': { version: at.version } })
    const stateItem = () => api.state && { '@id': '/_api/_/collaboration_states/1', 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
    const refused = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status }, data })
    const fields: FieldApi = {
      resource: async () => api.current ? itemOf(api.current, api.drafts.get(api.current)!) : itemOf(LIVE, api.live),
      async write(_cookie, iri, version, body) {
        if (iri === LIVE || api.drafts.has(iri) || iri === GONE || iri === NEW) {
          api.patched.push(iri)
          const at = iri === LIVE ? api.live : api.drafts.get(iri)
          if (!at) {
            throw refused(404)
          }
          if (version !== at.version) {
            throw refused(412)
          }
          Object.assign(at, { html: body.html as string, version: at.version + 1 })
          return itemOf(iri, at)
        }
        const invalid = invalidState(body)
        if (invalid) {
          throw invalid
        }
        if (version !== api.state!.version) {
          throw refused(412, stateItem())
        }
        api.state = { ...(body as { state: string, htmlHash: string }), version: api.state!.version + 1 }
        return stateItem()!
      },
      state: async () => stateItem(),
      async createState(_cookie, _iri, field, body) {
        const invalid = invalidState(body, field)
        if (invalid) {
          throw invalid
        }
        if (api.state) {
          throw refused(422)
        }
        api.state = { ...(body as { state: string, htmlHash: string }), version: 1 }
        return stateItem()!
      },
    }
    return { api, fields }
  }

  function linked(...docs: Y.Doc[]) {
    docs.forEach(doc => doc.on('update', (update: Uint8Array, origin: unknown) => {
      origin !== 'redis' && docs.filter(other => other !== doc).forEach(other => Y.applyUpdate(other, update, 'redis'))
    }))
  }

  test('a server that last knew a deleted draft keeps every word typed once it finds the new draft, and saves into it', async () => {
    const { api, fields } = replacedDraftApi()
    const one = serverWatching(fields)
    await one.field.load('cookie')

    api.drafts.delete(GONE)
    api.drafts.set(NEW, { html: '<p>Start</p>', version: 0 })
    api.current = NEW
    const two = serverWatching(fields)
    linked(one.doc, two.doc)
    await two.field.load('cookie')
    for (let save = 0; save < 13; save++) {
      type(two.doc, ` s${save}`)
      await two.field.save('cookie')
    }

    api.live = { html: '<p>Fresh</p>', version: api.live.version + 1 }
    api.drafts.set(NEW, { html: '<p>Fresh</p>', version: api.drafts.get(NEW)!.version + 1 })
    await two.field.refresh('cookie')
    const outsideFromSetup = [...one.outside, ...two.outside].length

    const words = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7']
    words.forEach((word, index) => type(index % 2 ? one.doc : two.doc, ` ${word}`))
    api.patched.length = 0

    await one.field.save('cookie')

    const html = texts.toHtml(one.doc)!
    expect([outsideFromSetup, words.filter(word => !html.includes(word)), [...one.outside, ...two.outside].length, api.patched.filter(iri => iri !== GONE), api.drafts.get(NEW)!.html.includes('w7')]).toEqual([1, [], 1, [NEW], true])
  })
})

describe('the hash a shared text keeps with its state', () => {
  test('is the stored HTML\'s, whatever the IRIs and however many saves, and a server loading after them all takes nothing from outside', async () => {
    const long = `/_api/component/html_contents/${'0123456789abcdef'.repeat(12)}`
    const { api, fields } = fakeApi('<p>Start</p>', long)
    const one = { doc: new Y.Doc(), outside: [] as string[] }
    const field = createSharedField(one.doc, long, 'html', fields, texts, 'server', { outside: () => one.outside.push('outside') })
    await field.load('cookie')
    for (let save = 0; save < 40; save++) {
      type(one.doc, ` s${save}`)
      await field.save('cookie')
    }
    const other = { doc: new Y.Doc(), outside: [] as string[] }
    const again = createSharedField(other.doc, long, 'html', fields, texts, 'server', { outside: () => other.outside.push('outside') })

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

  test('the stored HTML a text keeps in its document is the last one only, however many it takes in', async () => {
    const { api, fields } = fakeApi('<p>Start</p>')
    const { doc, field } = server(fields)
    await field.load('cookie')
    for (let change = 0; change < 12; change++) {
      type(doc, ` t${change}`)
      await field.save('cookie')
      api.live = { html: `<p>Changed ${change}</p>`, version: api.live.version + 1 }
      await field.refresh('cookie')
    }

    expect([doc.getMap('cwa:stored').toJSON(), [...doc.share.keys()].sort()]).toEqual([{ [`@l ${api.live.version}`]: '<p>Changed 11</p>' }, ['cwa:stored', 'default']])
  })
})

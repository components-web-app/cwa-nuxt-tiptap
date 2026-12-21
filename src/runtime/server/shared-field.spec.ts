import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createSharedField } from './shared-field'
import type { FieldApi } from './shared-field'
import { createTexts } from './text'
import { FIELD } from './y-document'

const LIVE = '/_api/component/html_contents/1'
const texts = createTexts([])

function fakeApi(html: string) {
  const api = {
    live: { html, version: 1 },
    state: undefined as undefined | { state: string, htmlHash: string, version: number },
    writes: [] as string[],
    refuseNext: 0,
  }
  const item = () => ({ '@id': LIVE, 'html': api.live.html, '_metadata': { version: api.live.version } })
  const stateItem = () => api.state && { '@id': '/_api/_/collaboration_states/1', 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
  const refused = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status }, data })
  const fields: FieldApi = {
    resource: async () => item(),
    async write(_cookie, iri, version, body) {
      if (iri === LIVE) {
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
      if (version !== api.state!.version) {
        throw refused(412, stateItem())
      }
      api.state = { ...(body as { state: string, htmlHash: string }), version: api.state!.version + 1 }
      return stateItem()!
    },
    state: async () => stateItem(),
    async createState(_cookie, _iri, _field, body) {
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

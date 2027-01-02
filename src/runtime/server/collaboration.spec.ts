import { afterEach, describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { FakeApi } from '../../../test/utils/fake-api'
import { serverWorld, synced, until } from '../../../test/utils/world'

const IRI = '/_/components/1'
type World = Awaited<ReturnType<typeof serverWorld>>
let world: World

async function start(html = '<p>Hello</p>') {
  world = await serverWorld(new FakeApi().component(IRI, html).user('sam', 'sam').user('kim', 'kim'))
  return world
}

afterEach(() => world?.stop())

describe('joining a text', () => {
  test('an admin the API lets edit it sees the stored HTML', async () => {
    const { windowOn } = await start()
    const sam = windowOn('sam')
    await synced(sam)

    expect(sam.html()).toBe('<p>Hello</p>')
  })

  test.each([
    ['someone the API refuses', 'nobody', {}],
    ['a window naming a text of another site', 'sam', { named: 'other.test' }],
  ])('%s is turned away', async (_, cookie, options) => {
    const { windowOn } = await start()
    const window = windowOn(cookie, options)

    await until(() => window.refused.length)
    expect([window.provider.isSynced, window.html()]).toEqual([false, null])
  })

  test('a window holding another history of the text is turned away before anything syncs, so nothing is doubled', async () => {
    const { windowOn } = await start()
    const stale = windowOn('sam', { lineage: 'another' })

    await until(() => stale.closed.some(close => close.reason === 'cwa:lineage'))
    expect(stale.html()).toBeNull()
  })
})

describe('typing', () => {
  test('two admins\' typing merges in both windows', async () => {
    const { windowOn } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])

    sam.type('Sam ')
    kim.type(' Kim', 6)

    await until(() => sam.html() === kim.html() && sam.html()!.includes('Kim') && sam.html()!.includes('Sam'))
    expect(sam.html()).toBe('<p>Sam Hello Kim</p>')
  })
})

describe('saving', () => {
  test('the HTML and its shared state are saved in one write, with If-Match, as the admin who typed, and every window hears it was saved', async () => {
    const { windowOn, api } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])

    sam.type('Sam ')

    await until(() => kim.messages.some(message => message.type === 'saved'))
    const [write] = api.writes()
    expect([api.writes().map(one => one.cookie), write!.ifMatch, write!.body.html, typeof write!.body.collaborationStates.html.state]).toEqual([['sam'], '"1"', '<p>Sam Hello</p>', 'string'])
  })

  test('a text reopened from its saved state keeps its history, so a window that kept its copy merges without doubling', async () => {
    const { windowOn, api } = await start()
    const sam = windowOn('sam')
    await synced(sam)
    sam.type('Sam ')
    await until(() => api.writes().length === 1)

    const kept = Y.encodeStateAsUpdate(sam.doc)
    sam.close()
    await until(() => !world.server.hocuspocus.documents.size)
    const again = windowOn('sam')
    Y.applyUpdate(again.doc, kept)
    await synced(again)

    expect(again.html()).toBe('<p>Sam Hello</p>')
  })

  test('someone leaving with typing not saved yet is saved at once, as them, and their cookie is never used after', async () => {
    const { windowOn, api } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])

    sam.type('Bye ')
    await until(() => kim.html() === '<p>Bye Hello</p>')
    const before = api.calls.length
    sam.close()
    await until(() => api.writes('sam').length === 1, 250)
    kim.type('Kim ')
    await until(() => api.writes('kim').length === 1)

    expect(api.calls.slice(before).filter(call => call.cookie === 'sam').map(call => [call.method, call.body?.html])).toEqual([['PATCH', '<p>Bye Hello</p>'], ['GET', undefined], ['GET', undefined], ['GET', undefined]])
  })

  test('when that save fails, their cookie is still dropped, and the next save by someone still here holds their words', async () => {
    const { windowOn, api } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])
    sam.type('Bye ')
    await until(() => kim.html() === '<p>Bye Hello</p>')

    api.down = true
    sam.close()
    await until(() => api.calls.some(call => call.cookie === 'sam' && call.method === 'PATCH'))
    api.down = false
    const before = api.calls.length
    kim.type('Kim ')

    await until(() => api.writes('kim').some(write => write.body.html === '<p>Kim Bye Hello</p>'))
    expect(api.calls.slice(before).filter(call => call.cookie === 'sam')).toEqual([])
  })
})

describe('a refused admin', () => {
  test('is disconnected at the next check, and their unsaved typing is taken back out for everyone', async () => {
    const { windowOn, api } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])
    api.down = true
    sam.type('Sneaky ')
    await until(() => kim.html() === '<p>Sneaky Hello</p>')

    api.down = false
    api.refused.add('sam')
    await (world.server as any).access.recheck()

    await until(() => kim.html() === '<p>Hello</p>')
    expect(sam.closed.map(close => close.reason)).toContain('cwa:refused')
  })
})

describe('Publish, Delete and Restore', () => {
  test('lock every window while they run, save first, then unlock with who did it', async () => {
    const { windowOn, api, server } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])
    kim.type('Kim ')
    await until(() => server.hocuspocus.documents.get('site.test/_/components/1#html')?.getXmlFragment('default').toString().includes('Kim'))

    await server.operate('site.test', 'sam', { action: 'publish', iri: IRI, step: 'begin' })
    await until(() => kim.room().lock?.reason === 'publish')
    expect(api.writes('kim').length).toBe(1)

    await server.operate('site.test', 'sam', { action: 'publish', iri: IRI, step: 'end' })
    await until(() => !kim.room().lock)
    expect(kim.room().notice).toMatchObject({ reason: 'publish', user: { id: '/_/users/sam', name: 'sam' } })
  })

  test('a Restore replaces the text with what the API holds after it', async () => {
    const { windowOn, api, server } = await start()
    const sam = windowOn('sam')
    await synced(sam)

    await server.operate('site.test', 'kim', { action: 'restore', iri: IRI, step: 'begin' })
    api.writeOutside(IRI, '<p>Restored</p>')
    await server.operate('site.test', 'kim', { action: 'restore', iri: IRI, step: 'end' })

    await until(() => sam.html() === '<p>Restored</p>' && !sam.room().lock)
    expect(sam.room().notice).toMatchObject({ reason: 'restore', user: { name: 'kim' } })
  })
})

describe('Keep mine', () => {
  test('puts the keeper\'s version in, saved as them, with a notice for everyone', async () => {
    const { windowOn, api, server } = await start()
    const [sam, kim] = [windowOn('sam'), windowOn('kim')]
    await Promise.all([synced(sam), synced(kim)])

    await server.operate('site.test', 'sam', { action: 'keep', iri: IRI, field: 'html', html: '<p>Mine, <strong>bold</strong></p>' })

    await until(() => kim.html() === '<p>Mine, <strong>bold</strong></p>' && kim.room().notice?.reason === 'keep')
    expect(api.writes('sam').at(-1)!.body.html).toBe('<p>Mine, <strong>bold</strong></p>')
  })
})

describe('a change from outside', () => {
  test('found when a save meets a newer version replaces the text, with a notice', async () => {
    const { windowOn, api } = await start()
    const sam = windowOn('sam')
    await synced(sam)
    api.writeOutside(IRI, '<p>From outside</p>')

    sam.type('Sam ')

    await until(() => sam.html() === '<p>From outside</p>' && sam.room().notice?.reason === 'outside')
  })
})

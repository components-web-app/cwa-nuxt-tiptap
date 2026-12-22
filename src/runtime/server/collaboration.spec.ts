// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Extension } from '@hocuspocus/server'
import { fakeApi, LIVE, reaches, serve, texts, type, until } from '../../../test/utils/site-collaboration'

const site = vi.hoisted(() => ({ fake: undefined as unknown as ReturnType<typeof import('../../../test/utils/site-collaboration').fakeApi>, settings: {} as Record<string, unknown> }))

vi.mock('#imports', () => ({ useNitroApp: () => ({ hooks: { callHook: async () => {} } }), useRuntimeConfig: () => ({ cwa: site.settings }) }))
vi.mock('@cwa/nuxt/server', () => ({ createCwaServerFetch: ({ cookie }: { cookie: string }) => site.fake.fetchFor(cookie) }))

const running: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map(stop => stop()))
  vi.restoreAllMocks()
  site.settings = {}
})

async function start() {
  site.fake = fakeApi()
  const { createCollaboration } = await import('./collaboration')
  const collaboration = createCollaboration()
  await collaboration.linked
  const contexts: { key: string, cookie?: string }[] = []
  collaboration.hocuspocus.configuration.extensions.push({ async connected({ context }) {
    contexts.push(context)
  } } as Extension)
  const sockets = await serve(collaboration)
  running.push(async () => {
    await sockets.stop()
    await collaboration.stop()
  })
  const hocuspocus = collaboration.hocuspocus
  const writesFrom = (index: number) => site.fake.api.requests.slice(index).filter(({ method }) => method !== 'GET').map(({ cookie }) => cookie)
  return { collaboration, hocuspocus, contexts, writesFrom, ...sockets, ...site.fake }
}

async function both() {
  const world = await start()
  const a = world.open('session=a')
  await world.synced(a)
  const b = world.open('session=b')
  await world.synced(b)
  await until(() => world.contexts.length === 2)
  await new Promise(resolve => setTimeout(resolve, 600))
  return { ...world, a, b, from: world.api.requests.length }
}

const stored = (html: string) => texts.serialize(texts.parse(html))

describe('whose cookie the site\'s server saves a text with', { timeout: 15_000 }, () => {
  test('a save goes out only with the cookie of somebody who typed since the last save, even when another window asks for one', async () => {
    const { a, b, api, writesFrom, from } = await both()
    type(a, '<p>Typed by A</p>')
    b.sendStateless('flush')

    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(new Set(writesFrom(from))).toEqual(new Set(['session=a']))
  })

  test('a save the API refuses for one person never goes out with another\'s cookie, and only their own windows hear it failed', async () => {
    const { a, b, api, writesFrom, from } = await both()
    api.refuse['session=a'] = { writes: 403 }
    type(a, '<p>Typed by A</p>')

    await until(() => a.refused)
    await until(() => texts.toHtml(b.document) === stored('<p>Start</p>'))
    await new Promise(resolve => setTimeout(resolve, 800))
    expect([new Set(writesFrom(from)), b.heard.filter(message => message.includes('failed')), a.heard.filter(message => message.includes('failed')), api.live.html]).toEqual([new Set(['session=a']), [], [JSON.stringify({ failed: 403 })], '<p>Start</p>'])
    expect(JSON.parse(b.heard.at(-1)!)).toEqual({ saved: expect.objectContaining({ '@id': LIVE }) })
  })

  test('typing of somebody sent away is taken out of the text, so the next save, as another, never carries it', async () => {
    const { a, b, api } = await both()
    api.refuse['session=a'] = { writes: 403 }
    type(a, '<p>Typed by A</p>')
    await until(() => a.refused && texts.toHtml(b.document) === stored('<p>Start</p>'))
    type(b, '<p>Start, and B</p>')

    await until(() => api.live.html === stored('<p>Start, and B</p>'))
    expect(texts.toHtml(b.document)).toBe(stored('<p>Start, and B</p>'))
  })

  test('leaving with typing unsaved saves it at once, as the one who leaves, never as who stays', async () => {
    const { a, b, api, writesFrom, from, close } = await both()
    type(a, '<p>Typed by A</p>')
    await until(() => texts.toHtml(b.document) === stored('<p>Typed by A</p>'))
    await close(a)

    await until(() => api.live.html === stored('<p>Typed by A</p>'), 400)
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(new Set(writesFrom(from))).toEqual(new Set(['session=a']))
  })

  test('once a window closes, nothing the server keeps holds its cookie, nor is any key the cookie itself', async () => {
    site.settings = { collaborationLog: true }
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { a, b, api, hocuspocus, contexts, close } = await both()
    type(a, '<p>Typed by A</p>')
    await close(a)
    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    expect(reaches(hocuspocus, 'session=a')).toBe(false)
    await until(() => texts.toHtml(b.document) === stored('<p>Typed by A</p>'))
    type(b, '<p>Typed by B</p>')
    await until(() => api.live.html === stored('<p>Typed by B</p>'))
    await close(b)

    await until(() => !hocuspocus.documents.size)
    expect([reaches(hocuspocus, 'session='), contexts.map(({ cookie }) => cookie ?? ''), contexts.filter(({ key }) => key.includes('session')), info.mock.calls.map(([line]) => String(line)).filter(line => line.includes(' unloaded ')).map(line => line.replace(/.* held=/, ''))]).toEqual([false, ['', ''], [], ['0']])
  })

  test('typing nobody is left to save as is named in a warning, never with a cookie, and holds no cookie while the text stays', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, b, api, hocuspocus, close } = await both()
    type(a, '<p>Typed by A</p>')
    api.down = true
    await close(a)
    await until(() => warn.mock.calls.some(([line]) => String(line).includes(LIVE)), 4000)
    api.down = false

    expect([reaches(hocuspocus, 'session=a'), warn.mock.calls.some(call => call.join(' ').includes('session')), texts.toHtml(b.document), api.live.html]).toEqual([false, false, stored('<p>Typed by A</p>'), '<p>Start</p>'])
  })

  test('typing the last to leave could not be saved stays held, with no cookie, until a warning names it as lost when the text unloads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { open, synced, api, hocuspocus, close } = await start()
    const a = open('session=a')
    await synced(a)
    type(a, '<p>Typed by A</p>')
    api.down = true
    await close(a)
    await new Promise(resolve => setTimeout(resolve, 300))
    const held = [hocuspocus.documents.size, reaches(hocuspocus, 'session=a')]
    await until(() => !hocuspocus.documents.size, 4000)

    expect([held, warn.mock.calls.map(call => call.join(' ')).filter(line => line.includes(LIVE) && line.includes('lost'))]).toEqual([[1, false], [expect.not.stringContaining('session')]])
  })

  test('typing that could not be saved as its typist left is saved as them when they come back, and as nobody else meanwhile', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { a, api, open, synced, writesFrom, from, close } = await both()
    type(a, '<p>Typed by A</p>')
    api.down = true
    await close(a)
    await new Promise(resolve => setTimeout(resolve, 1500))
    api.down = false
    await synced(open('session=a'))

    await until(() => api.live.html === stored('<p>Typed by A</p>'))
    expect(new Set(writesFrom(from))).toEqual(new Set(['session=a']))
  })
})

test('a Redis the server cannot set up still lets the collaboration be made, so it is never made broken for good', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  site.settings = { redisUrl: 'not a url' }
  const { collaboration } = await start()

  await expect(collaboration.linked).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Redis could not be set up'), expect.any(String))
})

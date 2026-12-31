import { afterEach, describe, expect, test, vi } from 'vitest'
import { answersLocks, fakeApi, roomOf, serve, texts, type, until } from '../../../test/utils/site-collaboration'
import type { FakeCwaApi } from '../../../test/utils/fake-cwa-api'
import { TEST_SECRET } from '../../../test/utils/signed-blobs'

interface Held { method: string, run: () => void }

const site = vi.hoisted(() => ({ fake: undefined as unknown as FakeCwaApi, paused: false, held: [] as Held[], status: undefined as number | undefined }))

function answerOf(cookie: string, path: string, { method, headers, query, body }: { method: string, headers: Record<string, string>, query: Record<string, string>, body?: unknown }) {
  try {
    const data = structuredClone(site.fake.handle(cookie, path, { method, headers, query, body: structuredClone(body) } as never)) as { _metadata?: { version?: number } } | undefined
    const version = data?._metadata?.version
    return { status: method === 'POST' ? 201 : 200, headers: new Headers(version === undefined ? {} : { etag: `"${version}"` }), _data: data }
  }
  catch (error) {
    const { statusCode, data } = error as { statusCode?: number, data?: unknown }
    if (!statusCode) {
      throw error
    }
    return { status: statusCode, headers: new Headers(), _data: data }
  }
}

function heldUntilResumed(cookie: string, path: string, request: { method: string, headers: Record<string, string>, query: Record<string, string>, body?: unknown }) {
  if (request.method === 'GET') {
    return Promise.reject(new Error('timeout'))
  }
  return new Promise((resolve) => {
    const run = () => resolve(site.status === undefined ? answerOf(cookie, path, request) : { status: site.status, headers: new Headers(), _data: { detail: 'fault' } })
    site.held.push({ method: request.method, run })
  })
}

vi.mock('#imports', () => ({ useNitroApp: () => ({ hooks: { callHook: async () => {} } }), useRuntimeConfig: () => ({ cwa: {} }) }))
vi.mock('@cwa/nuxt/server', () => ({
  createCwaServerFetch: ({ cookie }: { cookie: string }) => ({
    raw: async (path: string, { method = 'GET', headers = {}, query = {}, body }: { method?: string, headers?: Record<string, string>, query?: Record<string, string>, body?: unknown }) => site.paused && cookie === 'session=a' ? heldUntilResumed(cookie, path, { method, headers, query, body }) : answerOf(cookie, path, { method, headers, query, body }),
  }),
}))
vi.mock('./access/access', async (original) => {
  const real = await original<typeof import('./access/access')>()
  const start = Date.now()
  const sooner = () => start + (Date.now() - start) * 50
  return { ...real, RECHECK_MS: 300, createAccess: (deps: Parameters<typeof real.createAccess>[0]) => real.createAccess({ ...deps, now: sooner }) }
})

const running: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map(stop => stop()))
  site.paused = false
  site.held = []
  site.status = undefined
})

async function closedWhileSaving(status?: number) {
  site.fake = fakeApi('<p>Start</p>')
  site.status = status
  const { createCollaboration } = await import('./collaboration')
  const collaboration = await createCollaboration(TEST_SECRET)
  const world = await serve(collaboration)
  running.push(async () => {
    await world.stop()
    await collaboration.stop()
  })
  const room = () => texts.toHtml(collaboration.hocuspocus.documents.get(roomOf())!)
  const bob = answersLocks(await world.open('session=b'))
  await world.synced(bob)
  const alice = answersLocks(await world.open('session=a'))
  await world.synced(alice)
  site.paused = true
  type(alice, '<p>Start kept</p>')
  await until(() => site.held.some(({ method }) => method === 'PATCH'), 5000)
  await until(() => !!alice.closedWith, 5000)
  await new Promise(resolve => setTimeout(resolve, 300))
  const whileOut = room()
  site.paused = false
  site.held.splice(0).forEach(({ run }) => run())
  await new Promise(resolve => setTimeout(resolve, 3000))
  const answered = room()
  type(bob, `${answered?.replace('</p>', '')} later</p>`)
  await until(() => site.fake.api.live.html.includes('later'), 5000)
  return { alice, whileOut, answered, stored: site.fake.api.live.html, bob: texts.toHtml(bob.document) }
}

describe('a window closed as unconfirmed while the save as it is held by the API', { timeout: 30_000 }, () => {
  test('keeps its words in the room once that save is stored, and every later save keeps them', async () => {
    const { alice, whileOut, answered, stored, bob } = await closedWhileSaving()

    expect([alice.closedWith, whileOut, answered, stored, bob]).toEqual(['cwa:closed', '<p>Start kept</p>', '<p>Start kept</p>', '<p>Start kept later</p>', '<p>Start kept later</p>'])
  })

  test('has its words taken out once that save fails', async () => {
    const { alice, whileOut, answered, stored } = await closedWhileSaving(503)

    expect([alice.closedWith, whileOut, answered, stored]).toEqual(['cwa:closed', '<p>Start kept</p>', '<p>Start</p>', '<p>Start later</p>'])
  })
})

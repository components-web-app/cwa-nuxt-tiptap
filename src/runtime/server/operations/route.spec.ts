import { beforeEach, describe, expect, test, vi } from 'vitest'

const made = vi.hoisted(() => ({ collaboration: undefined as undefined | { operate: ReturnType<typeof vi.fn> } }))

vi.mock('#imports', () => ({
  defineEventHandler: (handler: unknown) => handler,
  createError: ({ statusCode }: { statusCode: number }) => Object.assign(new Error(`${statusCode}`), { statusCode }),
  getRequestHeaders: (event: { headers: Record<string, string> }) => event.headers,
  readBody: async (event: { body: unknown }) => event.body,
}))
vi.mock('../collaboration-server', () => ({ collaborationServer: async () => made.collaboration }))

type Handler = (event: unknown) => Promise<unknown>

const start = { iri: '/_api/component/html_contents/1', field: 'html', body: { type: 'start', opId: 'op-1', op: { kind: 'publish', iri: '/_api/component/html_contents/1', targetIri: '/_api/component/html_contents/1-draft-1' } } }
const event = () => ({ headers: { 'origin': 'https://site.test', 'x-forwarded-host': 'site.test', 'cookie': 'session=a' }, body: start, node: { res: { once: () => {} } } })

beforeEach(() => {
  made.collaboration = undefined
})

describe('an admin\'s plain request for an action', () => {
  test('is answered 503, as a server that can\'t be reached, while co-editing can\'t start', async () => {
    const handler = (await import('./route')).default as unknown as Handler

    await expect(handler(event())).rejects.toMatchObject({ statusCode: 503 })
  })

  test('is handed to the site\'s Hocuspocus once co-editing runs', async () => {
    made.collaboration = { operate: vi.fn(async () => ({ go: true })) }
    const handler = (await import('./route')).default as unknown as Handler

    expect([await handler(event()), made.collaboration.operate.mock.calls[0]?.[0]]).toEqual([{ go: true }, expect.objectContaining({ site: 'site.test', cookie: 'session=a', iri: start.iri, field: 'html' })])
  })
})

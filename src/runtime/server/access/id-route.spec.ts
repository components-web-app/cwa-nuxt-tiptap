import { beforeEach, describe, expect, test, vi } from 'vitest'

const made = vi.hoisted(() => ({ collaboration: undefined as undefined | { issue: ReturnType<typeof vi.fn> }, set: [] as [string, string][] }))

vi.mock('#imports', () => ({
  defineEventHandler: (handler: unknown) => handler,
  createError: ({ statusCode }: { statusCode: number }) => Object.assign(new Error(`${statusCode}`), { statusCode }),
  readBody: async (event: { body: unknown }) => event.body instanceof Error ? Promise.reject(event.body) : event.body,
}))
vi.mock('../collaboration-server', () => ({ collaborationServer: async () => made.collaboration }))

type Handler = (event: unknown) => Promise<unknown>

const TEXT = '/_api/component/html_contents/1#html'
const ISSUED = { clientId: 2 ** 53 - 1, grant: `1800000000000.${'A'.repeat(43)}`, user: '/_api/_/users/session=a' }
const HEADERS = { 'origin': 'https://site.test', 'x-forwarded-host': 'site.test', 'x-forwarded-for': '10.0.0.1', 'cookie': 'session=a' }
const event = (headers: Record<string, string> = {}, body: unknown = { text: TEXT, gen: 2 }) => ({ headers: new Headers({ ...HEADERS, ...headers }), body, node: { req: { socket: {} }, res: { setHeader: (name: string, value: string) => made.set.push([name, value]) } } })
const handler = async () => (await import('./id-route')).default as unknown as Handler

beforeEach(() => {
  made.collaboration = { issue: vi.fn(async () => ISSUED) }
  made.set = []
})

describe('a window\'s request for the editor ID it may write a text under', () => {
  test('is answered with the ID, grant and caller\'s own user the site\'s Hocuspocus issues for its site, cookie, published IRI, field and gen', async () => {
    const answer = await (await handler())(event())

    expect([answer, made.collaboration!.issue.mock.calls]).toEqual([ISSUED, [[{ site: 'site.test', cookie: 'session=a', iri: '/_api/component/html_contents/1', field: 'html', gen: 2, address: '10.0.0.1' }]]])
  })

  test.each([
    ['from another site\'s pages', { origin: 'https://other.test' }],
    ['with no origin, though the browser marks it same-origin', { 'origin': '', 'sec-fetch-site': 'same-origin' }],
    ['with no cookie', { cookie: '' }],
  ])('%s is refused, and nothing is issued', async (_, headers) => {
    await expect((await handler())(event(headers))).rejects.toMatchObject({ statusCode: 403 })
    expect(made.collaboration!.issue).not.toHaveBeenCalled()
  })

  test.each([
    ['no body', null],
    ['a body that is not JSON', new SyntaxError('Unexpected token')],
    ['no text', { gen: 0 }],
    ['a text with no field', { text: '/_api/component/html_contents/1', gen: 0 }],
    ['no gen', { text: TEXT }],
    ['a gen below 0', { text: TEXT, gen: -1 }],
    ['a gen that is not whole', { text: TEXT, gen: 1.5 }],
    ['a gen in words', { text: TEXT, gen: '2' }],
  ])('naming %s is answered 400', async (_, body) => {
    await expect((await handler())(event({}, body))).rejects.toMatchObject({ statusCode: 400 })
  })

  test('from someone the API refuses is refused', async () => {
    made.collaboration!.issue.mockResolvedValueOnce('refused')

    await expect((await handler())(event())).rejects.toMatchObject({ statusCode: 403 })
  })

  test('while the API can\'t answer who someone is, is answered 503, as a server that can\'t be reached', async () => {
    made.collaboration!.issue.mockResolvedValueOnce('unreachable')

    await expect((await handler())(event())).rejects.toMatchObject({ statusCode: 503 })
  })

  test('is answered 503, as a server that can\'t be reached, while co-editing can\'t start', async () => {
    made.collaboration = undefined

    await expect((await handler())(event())).rejects.toMatchObject({ statusCode: 503 })
  })

  test.each([
    ['issued', () => {}, event()],
    ['refused for its origin', () => {}, event({ origin: 'https://other.test' })],
    ['naming no gen', () => {}, event({}, { text: TEXT })],
    ['refused by the API', () => made.collaboration!.issue.mockResolvedValueOnce('refused'), event()],
    ['while the API can\'t be reached', () => made.collaboration!.issue.mockResolvedValueOnce('unreachable'), event()],
    ['while co-editing can\'t start', () => made.collaboration = undefined, event()],
  ])('%s, is answered for this person alone and kept by no cache', async (_, given, asked) => {
    given()

    await (await handler())(asked).catch(() => {})

    expect(made.set).toEqual([['cache-control', 'private, no-store']])
  })
})

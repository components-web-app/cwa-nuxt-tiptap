import { beforeEach, describe, expect, test, vi } from 'vitest'

const made = vi.hoisted(() => ({ collaboration: undefined as undefined | { issue: ReturnType<typeof vi.fn> } }))

vi.mock('#imports', () => ({
  defineEventHandler: (handler: unknown) => handler,
  createError: ({ statusCode }: { statusCode: number }) => Object.assign(new Error(`${statusCode}`), { statusCode }),
  getRequestHeaders: (event: { headers: Record<string, string> }) => event.headers,
  getQuery: (event: { query: Record<string, string> }) => event.query,
}))
vi.mock('../collaboration-server', () => ({ collaborationServer: async () => made.collaboration }))

type Handler = (event: unknown) => Promise<unknown>

const TEXT = '/_api/component/html_contents/1#html'
const ISSUED = { clientId: 2 ** 53 - 1, grant: `1800000000000.${'A'.repeat(43)}` }
const event = (headers: Record<string, string> = {}, query: Record<string, unknown> = { text: TEXT, gen: '2' }) => ({ headers: { 'origin': 'https://site.test', 'x-forwarded-host': 'site.test', 'x-forwarded-for': '10.0.0.1', 'cookie': 'session=a', ...headers }, query, node: { req: { socket: {} } } })
const handler = async () => (await import('./id-route')).default as unknown as Handler

beforeEach(() => {
  made.collaboration = { issue: vi.fn(async () => ISSUED) }
})

describe('a window\'s request for the editor ID it may write a text under', () => {
  test('is answered with the ID and grant the site\'s Hocuspocus issues for its site, cookie, published IRI, field and gen', async () => {
    const answer = await (await handler())(event())

    expect([answer, made.collaboration!.issue.mock.calls]).toEqual([ISSUED, [[{ site: 'site.test', cookie: 'session=a', iri: '/_api/component/html_contents/1', field: 'html', gen: 2, address: '10.0.0.1' }]]])
  })

  test('from the site\'s own pages, as a browser marks a same-origin request that carries no origin, is answered', async () => {
    const { origin: _, ...headers } = event().headers

    await expect((await handler())({ ...event(), headers: { ...headers, 'sec-fetch-site': 'same-origin' } })).resolves.toEqual(ISSUED)
  })

  test.each([
    ['from another site\'s pages, by their origin', { origin: 'https://other.test' }],
    ['from another site\'s pages, by the browser\'s mark', { 'origin': '', 'sec-fetch-site': 'cross-site' }],
    ['with no cookie', { cookie: '' }],
  ])('%s is refused, and nothing is issued', async (_, headers) => {
    await expect((await handler())(event(headers))).rejects.toMatchObject({ statusCode: 403 })
    expect(made.collaboration!.issue).not.toHaveBeenCalled()
  })

  test.each([
    ['no text', { gen: '0' }],
    ['a text with no field', { text: '/_api/component/html_contents/1', gen: '0' }],
    ['no gen', { text: TEXT }],
    ['a gen that is not a count', { text: TEXT, gen: '-1' }],
    ['a gen of words', { text: TEXT, gen: 'one' }],
  ])('naming %s is answered 400', async (_, query) => {
    await expect((await handler())(event({}, query))).rejects.toMatchObject({ statusCode: 400 })
  })

  test('from someone the API does not let edit the text is refused', async () => {
    made.collaboration!.issue.mockResolvedValueOnce(undefined)

    await expect((await handler())(event())).rejects.toMatchObject({ statusCode: 403 })
  })

  test('is answered 503, as a server that can\'t be reached, while co-editing can\'t start', async () => {
    made.collaboration = undefined

    await expect((await handler())(event())).rejects.toMatchObject({ statusCode: 503 })
  })
})

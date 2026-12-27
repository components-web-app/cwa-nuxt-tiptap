import { beforeEach, describe, expect, test, vi } from 'vitest'

const made = vi.hoisted(() => ({ loaded: 0, secret: undefined as unknown, created: [] as { secret: string, hocuspocus: { handleConnection: ReturnType<typeof vi.fn> }, stop: ReturnType<typeof vi.fn> }[] }))

vi.mock('#imports', () => ({ defineWebSocketHandler: (hooks: unknown) => hooks, defineNitroPlugin: (plugin: unknown) => plugin, useRuntimeConfig: () => ({ cwa: { collaborationSecret: made.secret } }) }))
function collaboration() {
  made.loaded++
  return {
    createCollaboration: async (secret: string) => {
      const server = { secret, hocuspocus: { handleConnection: vi.fn((..._: unknown[]) => ({})) }, stop: vi.fn(async () => {}) }
      made.created.push(server)
      await new Promise<void>(resolve => setTimeout(resolve, 10))
      return server
    },
  }
}

type Hooks = { upgrade: (request: Request) => Promise<void>, open: (peer: object) => void }
type Plugin = (nitro: { hooks: { hook: (name: string, run: () => Promise<void>) => void } }) => void

async function load() {
  const route = (await import('./route')).default as unknown as Hooks
  const plugin = (await import('./shutdown')).default as unknown as Plugin
  const closing: (() => Promise<void>)[] = []
  plugin({ hooks: { hook: (name, run) => name === 'close' && closing.push(run) } })
  return { route, close: () => Promise.all(closing.map(run => run())) }
}

const upgrade = (origin = 'https://site.test') => ({ headers: new Headers({ origin, 'x-forwarded-host': 'site.test' }) }) as unknown as Request
const peer = () => ({ websocket: {}, request: upgrade() })

beforeEach(() => {
  vi.resetModules()
  vi.doMock('./collaboration', collaboration)
  made.loaded = 0
  made.created.length = 0
  made.secret = 'a secret of at least thirty-two characters'
})

describe('the site\'s Hocuspocus', () => {
  test('is neither loaded nor made by loading the route and the shutdown plugin', async () => {
    await load()

    expect([made.loaded, made.created.length]).toEqual([0, 0])
  })

  test('is not made by a server that starts and stops with nobody connecting', async () => {
    const { close } = await load()
    await close()

    expect([made.loaded, made.created.length]).toEqual([0, 0])
  })

  test('is not made for an upgrade from another site', async () => {
    const { route } = await load()

    await expect(route.upgrade(upgrade('https://elsewhere.test'))).rejects.toBeInstanceOf(Response)
    expect(made.created).toHaveLength(0)
  })

  test('is made once for two editors connecting together, and both are handed to it', async () => {
    const { route } = await load()
    await Promise.all([route.upgrade(upgrade()), route.upgrade(upgrade())])
    route.open(peer())
    route.open(peer())

    expect(made.created).toHaveLength(1)
    expect(made.created[0]!.hocuspocus.handleConnection).toHaveBeenCalledTimes(2)
  })

  test('is handed the socket\'s own address for a connection that came without a proxy', async () => {
    const { route } = await load()
    await route.upgrade(upgrade())
    route.open({ ...peer(), remoteAddress: '192.0.2.4' })

    expect(made.created[0]!.hocuspocus.handleConnection.mock.calls[0]).toEqual([{}, expect.any(Object), { address: '192.0.2.4' }])
  })

  test('is made with the site\'s secret', async () => {
    const { route } = await load()
    await route.upgrade(upgrade())

    expect(made.created.map(({ secret }) => secret)).toEqual(['a secret of at least thirty-two characters'])
  })

  test.each([['no', undefined], ['a short', 'x'.repeat(31)]])('with %s secret, is neither loaded nor made, each upgrade is answered 503 as a server that can\'t be reached, and one error names the setting', async (_name, secret) => {
    made.secret = secret
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { route, close } = await load()
    const answers = await Promise.all([route.upgrade(upgrade()), route.upgrade(upgrade())].map(upgrading => upgrading.catch((answer: Response) => answer.status)))
    await close()

    expect([made.loaded, made.created.length, answers, error.mock.calls]).toEqual([0, 0, [503, 503], [[expect.stringMatching(/^\[@cwa\/nuxt-tiptap\] .*NUXT_CWA_COLLABORATION_SECRET.*at least 32 characters/)]]])
  })

  test('with no secret, the error naming the setting is logged as the server starts, before anyone connects', async () => {
    made.secret = undefined
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await load()

    expect(error.mock.calls).toEqual([[expect.stringMatching(/NUXT_CWA_COLLABORATION_SECRET/)]])
  })

  test('with its secret, nothing is logged as the server starts', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await load()

    expect(error.mock.calls).toEqual([])
  })

  test('is stopped with the server once it was made', async () => {
    const { route, close } = await load()
    await route.upgrade(upgrade())
    await close()

    expect(made.created[0]!.stop).toHaveBeenCalledOnce()
  })

  test('is stopped with the server while it is still being made', async () => {
    const { route, close } = await load()
    const upgrading = route.upgrade(upgrade())
    await vi.waitFor(() => expect(made.created).toHaveLength(1))
    await close()
    await upgrading

    expect(made.created[0]!.stop).toHaveBeenCalledOnce()
  })
})

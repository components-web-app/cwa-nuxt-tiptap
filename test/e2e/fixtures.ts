import { execFile, execFileSync, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { test as base, chromium, expect } from '@playwright/test'
import type { Browser, Page, TestInfo } from '@playwright/test'
import type * as Y from 'yjs'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'

export { expect }

const APP = new URL('./app/', import.meta.url).pathname
export const API = 'http://127.0.0.1:4950'
export const SITE_PORTS = [4961, 4962] as const
export const REDIS_PORT = 4970
export const LINKED_HOST = 'cwa.test'
export const START = '<p>First</p><p>Last</p>'

export const control = (body: object = {}) => fetch(`${API}/control`, { method: 'POST', body: JSON.stringify(body) }).then(response => response.json())

export async function stored(text = '1') {
  const { texts } = await control()
  return String((texts[text].draft ?? texts[text].live).html)
}

export const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

export class SiteServer {
  readonly log: string[] = []
  private child?: ChildProcess

  constructor(readonly port: number, readonly origin: string, readonly browser: () => Browser, private readonly env: Record<string, string> = {}) {}

  get running() {
    return !!this.child
  }

  async start(env: Record<string, string> = {}) {
    this.log.push(`--- server starting ${new Date().toISOString()}`)
    const child = spawn('node', ['.output/server/index.mjs'], { cwd: APP, env: { ...process.env, PORT: String(this.port), HOST: '127.0.0.1', NUXT_CWA_COLLABORATION_LOG: 'true', ...this.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const keep = (chunk: Buffer) => this.log.push(...String(chunk).split('\n').filter(Boolean))
    child.stdout!.on('data', keep)
    child.stderr!.on('data', keep)
    const exited = new Promise<never>((_, reject) => child.once('exit', code => reject(new Error(`The site server on ${this.port} exited with ${code} while starting:\n${this.log.slice(-40).join('\n')}`))))
    const ready = expect.poll(() => fetch(`http://127.0.0.1:${this.port}/field`).then(response => response.ok, () => false), { timeout: 30_000, message: `The site server on ${this.port} did not answer` }).toBe(true)
    try {
      await Promise.race([exited, ready])
    }
    catch (error) {
      child.kill('SIGKILL')
      throw error
    }
    exited.catch(() => {})
    this.child = child
    this.log.push(`--- server started ${new Date().toISOString()}`)
  }

  async stop(signal: NodeJS.Signals = 'SIGTERM') {
    const stopping = this.child
    this.child = undefined
    this.log.push(`--- server stopping ${signal} ${new Date().toISOString()}`)
    if (stopping && stopping.exitCode === null && stopping.signalCode === null) {
      const exited = new Promise(resolve => stopping.once('exit', resolve))
      stopping.kill(signal)
      await exited
    }
  }

  async restart(env: Record<string, string> = {}) {
    await this.stop('SIGKILL')
    await this.start(env)
  }

  lines(pattern: RegExp) {
    return this.log.filter(line => pattern.test(line))
  }
}

export function editor(page: Page) {
  return page.getByRole('textbox', { name: /^Content/ })
}

export function field(page: Page) {
  return page.locator('.ProseMirror').first()
}

export function text(page: Page) {
  return page.evaluate(() => {
    const copy = document.querySelector('.ProseMirror')!.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.cwa-tiptap-caret, [contenteditable="false"]').forEach(caret => caret.remove())
    return copy.textContent ?? ''
  })
}

export const held = (page: Page) => page.getByRole('status').filter({ hasText: /Publishing…|Deleting…|Adding…/ })
export const version = (page: Page) => page.getByTestId('version')
export const fieldState = (page: Page) => page.getByTestId('field-state')

export function count(haystack: string, word: string) {
  return haystack.split(new RegExp(`${word}(?!\\d)`)).length - 1
}

export async function typeWords(page: Page, who: string, total: number, at: 'start' | 'end', pace = 0, delay = 25) {
  const words: string[] = []
  await page.locator('.ProseMirror p').nth(at === 'start' ? 0 : -1).click()
  await page.keyboard.press(at === 'start' ? 'Home' : 'End')
  for (let index = 0; index < total; index++) {
    const word = `${who}${String(index).padStart(2, '0')}`
    await page.keyboard.type(at === 'start' ? `${word} ` : ` ${word}`, { delay })
    words.push(word)
    pace && await page.waitForTimeout(pace)
  }
  return words
}

export async function expectEverywhere(pages: Page[], words: string[], timeout = 20_000, of = '1') {
  const wrong = async () => {
    const texts = [...await Promise.all(pages.map(text)), await stored(of)]
    return texts.map(found => words.filter(word => count(found, word) !== 1).map(word => `${word}×${count(found, word)}`))
  }
  await expect.poll(wrong, { timeout }).toEqual([...pages.map(() => []), []])
}

export function keepingMine(pages: Page[]) {
  const kept: number[] = pages.map(() => 0)
  let on = true
  const clicking = (async () => {
    while (on) {
      await Promise.all(pages.map(async (page, index) => {
        const keep = page.getByTestId('remote-change-keep')
        await keep.isVisible().catch(() => false) && await keep.click({ timeout: 1_000 }).then(() => kept[index]!++, () => {})
      }))
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  })()
  return async () => {
    on = false
    await clicking
    return kept
  }
}

export interface OpenOptions { user?: string, path?: string, ready?: boolean }

interface Fixtures {
  api: { control: typeof control, stored: typeof stored }
  site: SiteServer
  linked: [SiteServer, SiteServer]
  open: (on: SiteServer, options?: OpenOptions) => Promise<Page>
  siteClient: (site: string, named?: string, on?: SiteServer, iri?: string) => ReturnType<typeof clientOf>
}

interface WorkerFixtures {
  redis: string
  linkedBrowsers: [Browser, Browser]
}

function clientOf(port: number, site: string, named: string, iri = '/_api/component/html_contents/1') {
  const headers = { 'origin': `http://${site}`, 'x-forwarded-host': site, 'cookie': 'user=admin' }
  const Socket = class extends WebSocket {
    constructor(url: string) {
      super(url, { headers } as never)
    }
  }
  const websocketProvider = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/_cwa/collaboration`, WebSocketPolyfill: Socket })
  let refused = false
  const provider = new HocuspocusProvider({ websocketProvider, name: `${named}${iri}#html`, onAuthenticationFailed: () => refused = true })
  provider.attach()
  const fragment = provider.document.getXmlFragment('default')
  return {
    synced: () => expect.poll(() => provider.isSynced, { timeout: 10_000 }).toBe(true),
    refused: () => refused,
    text: () => fragment.toString(),
    hold: (reason: string | false) => provider.sendStateless(JSON.stringify({ hold: reason })),
    flush: (id: string) => new Promise<string>((resolve) => {
      const heard = ({ payload }: { payload: string }) => payload.includes(`"flushed":"${id}"`) && resolve(payload)
      provider.on('stateless', heard)
      provider.sendStateless(JSON.stringify({ flush: id }))
    }),
    type(words: string) {
      provider.document.transact(() => {
        const paragraph = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText
        paragraph.insert(paragraph.length, words)
      })
    },
    close() {
      provider.destroy()
      websocketProvider.destroy()
    },
  }
}

async function attachServers(testInfo: TestInfo, servers: SiteServer[]) {
  if (testInfo.status !== testInfo.expectedStatus) {
    for (const server of servers) {
      await testInfo.attach(`server-${server.port}.log`, { body: server.log.join('\n'), contentType: 'text/plain' })
    }
  }
}

/* eslint-disable no-empty-pattern */
export const test = base.extend<Fixtures, WorkerFixtures>({
  api: [async ({}, use, testInfo) => {
    await control({ reset: { live: { html: START } }, set: { reword: 'none' } })
    await use({ control, stored })
    testInfo.status !== testInfo.expectedStatus && await testInfo.attach('api.json', { body: JSON.stringify(await control().catch(error => ({ error: String(error) })), null, 1), contentType: 'application/json' })
  }, { auto: true }],

  site: async ({ browser }, use, testInfo) => {
    const site = new SiteServer(SITE_PORTS[0], `http://127.0.0.1:${SITE_PORTS[0]}`, () => browser)
    await site.start()
    await use(site)
    await site.stop('SIGKILL')
    await attachServers(testInfo, [site])
  },

  redis: [async ({}, use) => {
    if (process.env.E2E_REDIS_URL) {
      await use(process.env.E2E_REDIS_URL)
      return
    }
    const name = 'cwa-tiptap-e2e-redis'
    execFileSync('docker', ['run', '--rm', '-d', '--name', name, '-p', `127.0.0.1:${REDIS_PORT}:6379`, 'redis:8'], { stdio: 'pipe' })
    try {
      const ping = () => new Promise<string>(resolve => execFile('docker', ['exec', name, 'redis-cli', 'ping'], (_error, out) => resolve(String(out).trim())))
      await expect.poll(ping, { timeout: 30_000, message: 'Redis did not start' }).toBe('PONG')
      await use(`redis://127.0.0.1:${REDIS_PORT}`)
    }
    finally {
      execFileSync('docker', ['stop', name], { stdio: 'pipe' })
    }
  }, { scope: 'worker' }],

  linkedBrowsers: [async ({ launchOptions }, use) => {
    const browsers = await Promise.all(SITE_PORTS.map(port => chromium.launch({ ...launchOptions, args: [`--host-resolver-rules=MAP ${LINKED_HOST} 127.0.0.1:${port}`] }))) as [Browser, Browser]
    await use(browsers)
    await Promise.all(browsers.map(browser => browser.close()))
  }, { scope: 'worker' }],

  linked: async ({ redis, linkedBrowsers }, use, testInfo) => {
    const env = { NUXT_CWA_REDIS_URL: redis, NUXT_PUBLIC_CWA_API_URL_BROWSER: `http://${LINKED_HOST}/_api` }
    const servers = SITE_PORTS.map((port, index) => new SiteServer(port, `http://${LINKED_HOST}`, () => linkedBrowsers[index]!, env)) as [SiteServer, SiteServer]
    await Promise.all(servers.map(server => server.start()))
    await use(servers)
    await Promise.all(servers.map(server => server.stop('SIGKILL')))
    await attachServers(testInfo, servers)
  },

  open: async ({}, use, testInfo) => {
    const pages: Page[] = []
    await use(async (on, { user = 'admin', path = '/editor', ready = true } = {}) => {
      const context = await on.browser().newContext()
      await context.addCookies([{ name: 'user', value: user, url: on.origin }])
      const page = await context.newPage()
      pages.push(page)
      await page.goto(`${on.origin}${path}`)
      if (ready) {
        await expect(editor(page)).toBeVisible({ timeout: 20_000 })
        on.origin.includes(LINKED_HOST) && await expect.poll(() => on.lines(/ redis-on/).length, { timeout: 15_000, message: `Server ${on.port} never linked through Redis` }).toBeGreaterThan(0)
      }
      return page
    })
    if (testInfo.status !== testInfo.expectedStatus) {
      const windows = await Promise.all(pages.filter(page => !page.isClosed()).map(page => page.evaluate(() => [...document.querySelectorAll('.ProseMirror')].map(found => ({
        text: found.textContent,
        editable: found.getAttribute('contenteditable'),
        readonly: found.getAttribute('aria-readonly'),
        notices: [...document.querySelectorAll('[role="status"]')].map(notice => notice.textContent),
        focused: found.contains(document.activeElement),
      }))).catch(error => String(error))))
      await testInfo.attach('windows.json', { body: JSON.stringify(windows, null, 1), contentType: 'application/json' })
    }
    await Promise.all(pages.map(page => page.context().close().catch(() => {})))
  },

  siteClient: async ({}, use) => {
    const clients: ReturnType<typeof clientOf>[] = []
    await use((site, named = site, on, iri) => {
      const client = clientOf(on?.port ?? SITE_PORTS[0], site, named, iri)
      clients.push(client)
      return client
    })
    clients.forEach(client => client.close())
  },
})
/* eslint-enable no-empty-pattern */

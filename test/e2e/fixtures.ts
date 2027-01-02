import { execFile, execFileSync, spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { gunzipSync } from 'node:zlib'
import type { ChildProcess } from 'node:child_process'
import { test as base, chromium, expect } from '@playwright/test'
import type { Browser, Page, TestInfo } from '@playwright/test'
import * as Y from 'yjs'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'

export { expect }

const APP = new URL('./app/', import.meta.url).pathname
export const API = 'http://127.0.0.1:4950'
export const SITE_PORTS = (process.env.E2E_SITE_PORTS ?? '4961,4962').split(',').map(Number) as [number, number]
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
  readonly times: number[] = []
  private child?: ChildProcess

  constructor(readonly port: number, readonly origin: string, readonly browser: () => Browser, private readonly env: Record<string, string> = {}) {}

  get running() {
    return !!this.child
  }

  async start(env: Record<string, string> = {}) {
    this.log.push(`--- server starting ${new Date().toISOString()}`)
    const child = spawn('node', ['.output/server/index.mjs'], { cwd: APP, env: { ...process.env, PORT: String(this.port), HOST: '127.0.0.1', NUXT_CWA_COLLABORATION_LOG: 'true', NUXT_CWA_COLLABORATION_SECRET: 'the secret every server of the e2e site shares', ...this.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const keep = (chunk: Buffer) => String(chunk).split('\n').filter(Boolean).forEach((line) => {
      this.times[this.log.push(line) - 1] = Date.now()
    })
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

export const LOCKED = 'Locked while a change elsewhere runs… What you type is kept until it is done.'
export const held = (page: Page) => page.getByRole('status').filter({ hasText: LOCKED })
export const notice = (page: Page) => page.locator('.cwa-tiptap-notice')
export const conflict = (page: Page) => page.getByRole('group', { name: /^This text was changed/ })
export const copyOnly = (page: Page) => page.getByRole('group', { name: /Some of your words can't go back in where you typed them\. Copy them before you continue\.$/ })
export async function copied(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.evaluate(() => {
    let held = ''
    navigator.clipboard ?? Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => (held = text), readText: async () => held } })
  })
  await page.locator('.cwa-tiptap-conflict').getByRole('button', { name: 'Copy' }).click()
  return page.evaluate(() => navigator.clipboard.readText())
}
export const ladder = (page: Page) => page.locator('.cwa-tiptap-waiting')
export const restore = (page: Page, html: string) => page.evaluate((html) => {
  void (window as unknown as { restore: (html: string) => Promise<void> }).restore(html)
}, html)
export const holdActions = (page: Page) => page.evaluate(() => {
  (window as unknown as { holdActions: () => void }).holdActions()
})
export const releaseActions = (page: Page) => page.evaluate(() => (window as unknown as { releaseActions: () => void }).releaseActions())
export const outcome = (page: Page) => page.getByTestId('action')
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

function bulks(buffer: Buffer, found: string[]) {
  let at = 0
  while (at < buffer.length) {
    const end = buffer.indexOf('\r\n', at)
    if (end < 0) {
      break
    }
    const kind = String.fromCharCode(buffer[at]!)
    const size = Number(buffer.subarray(at + 1, end).toString())
    at = end + 2
    if (kind === '$' && size >= 0) {
      found.push(buffer.subarray(at, at + size).toString('latin1'))
      at += size + 2
    }
  }
  return at
}

function unpacked(text: string) {
  try {
    return gunzipSync(Buffer.from(text, 'base64')).toString()
  }
  catch {
    return text
  }
}

async function flushRedis(url: string) {
  const { hostname, port } = new URL(url)
  const socket = connect(Number(port), hostname)
  await new Promise(resolve => socket.once('connect', resolve))
  const answered = new Promise(resolve => socket.once('data', resolve))
  socket.write('*1\r\n$8\r\nFLUSHALL\r\n')
  await answered
  socket.destroy()
}

export async function listenRedis(url: string) {
  const { hostname, port } = new URL(url)
  const socket = connect(Number(port), hostname)
  await new Promise(resolve => socket.once('connect', resolve))
  const chunks: Buffer[] = []
  socket.on('data', chunk => chunks.push(Buffer.from(chunk)))
  socket.write('*2\r\n$10\r\nPSUBSCRIBE\r\n$1\r\n*\r\n')
  return {
    async stop() {
      socket.destroy()
      const found: string[] = []
      bulks(Buffer.concat(chunks), found)
      return found.map(unpacked)
    },
  }
}

export interface OpenOptions { user?: string, path?: string, ready?: boolean, cuttable?: boolean }

const cutOffs = new WeakMap<Page, { off: () => void, on: () => void, mute: () => void, dropAfter: (passed: string, thenOff?: boolean) => void, holdHellos: () => void, hellos: () => number, greet: () => void, holdNextAck: (ms: number, meanwhile: () => Promise<unknown>) => void }>()

const isHello = (message: string | Buffer) => String(message).includes('"type":"hello"')

async function routeSockets(page: Page) {
  const held: (() => void)[] = []
  const hellos: (() => void)[] = []
  const open = new Set<() => void>()
  let dropAt: string | undefined
  let offAfterDrop = false
  let off = false
  let muted = false
  let greeting = true
  let ackHold: { ms: number, meanwhile: () => Promise<unknown> } | undefined
  const pass = (send: () => void) => off ? held.push(send) : send()
  const isAck = (message: string | Buffer) => String(message).includes('"type":"locked"')
  await page.routeWebSocket(/.*/, (socket) => {
    const server = socket.connectToServer()
    const close = () => {
      open.delete(close)
      server.close()
      socket.close()
    }
    open.add(close)
    const dropping = (message: string | Buffer) => {
      if (dropAt && String(message).includes(dropAt)) {
        dropAt = undefined
        off ||= offAfterDrop
        ;[...open].forEach(drop => drop())
      }
    }
    socket.onMessage((message) => {
      const holding = ackHold && isAck(message) ? ackHold : undefined
      holding && (ackHold = undefined)
      holding ? void holding.meanwhile().then(() => setTimeout(() => server.send(message), holding.ms)) : muted || pass(() => server.send(message))
      dropping(message)
    })
    server.onMessage((message) => {
      greeting || !isHello(message) ? pass(() => socket.send(message)) : hellos.push(() => socket.send(message))
      dropping(message)
    })
    server.onClose(() => pass(() => socket.close()))
    socket.onClose(close)
  })
  cutOffs.set(page, {
    off: () => off = true,
    mute: () => muted = true,
    dropAfter(passed, thenOff = false) {
      dropAt = passed
      offAfterDrop = thenOff
    },
    holdHellos: () => greeting = false,
    hellos: () => hellos.length,
    holdNextAck: (ms, meanwhile) => ackHold = { ms, meanwhile },
    greet() {
      greeting = true
      hellos.splice(0).forEach(send => send())
    },
    on() {
      off = false
      muted = false
      held.splice(0).forEach(send => send())
    },
  })
}

export function networkOf(page: Page) {
  return cutOffs.get(page)!
}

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

async function clientOf(port: number, site: string, named: string, iri = '/_api/component/html_contents/1') {
  const headers = { 'origin': `http://${site}`, 'x-forwarded-host': site, 'cookie': 'user=admin' }
  const answer = await fetch(`http://127.0.0.1:${port}/_cwa/collaboration/id`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ text: `${iri}#html`, gen: 0 }) })
  const issued = answer.ok ? await answer.json() as { clientId: number, grant: string } : undefined
  const Socket = class extends WebSocket {
    constructor(url: string) {
      super(url, { headers } as never)
    }
  }
  const websocketProvider = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/_cwa/collaboration`, WebSocketPolyfill: Socket })
  let refused = false
  const document = new Y.Doc()
  issued && (document.clientID = issued.clientId)
  const provider = new HocuspocusProvider({ websocketProvider, name: `${named}${iri}#html@0`, document, sessionAwareness: true, token: issued ? `${issued.clientId}.${issued.grant}` : '', onAuthenticationFailed: () => refused = true })
  provider.attach()
  const fragment = provider.document.getXmlFragment('default')
  return {
    synced: () => expect.poll(() => provider.isSynced, { timeout: 10_000 }).toBe(true),
    refused: () => refused,
    text: () => fragment.toString(),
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

async function keep(testInfo: TestInfo, name: string, body: string, contentType: string) {
  const path = testInfo.outputPath(name)
  writeFileSync(path, body)
  await testInfo.attach(name, { path, contentType })
}

async function attachServers(testInfo: TestInfo, servers: SiteServer[]) {
  if (testInfo.status !== testInfo.expectedStatus) {
    for (const server of servers) {
      await keep(testInfo, `server-${server.port}.log`, server.log.map((line, index) => `${server.times[index] ?? ''} ${line}`).join('\n'), 'text/plain')
    }
  }
}

/* eslint-disable no-empty-pattern */
export const test = base.extend<Fixtures, WorkerFixtures>({
  api: [async ({}, use, testInfo) => {
    await control({ reset: { live: { html: START } }, set: { reword: 'none' } })
    await use({ control, stored })
    testInfo.status !== testInfo.expectedStatus && await keep(testInfo, 'api.json', JSON.stringify(await control().catch(error => ({ error: String(error) })), null, 1), 'application/json')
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
    const name = `cwa-tiptap-e2e-redis-${process.pid}`
    execFileSync('docker', ['run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::6379', 'redis:8'], { stdio: 'pipe' })
    try {
      const ping = () => new Promise<string>(resolve => execFile('docker', ['exec', name, 'redis-cli', 'ping'], (_error, out) => resolve(String(out).trim())))
      await expect.poll(ping, { timeout: 30_000, message: 'Redis did not start' }).toBe('PONG')
      const port = String(execFileSync('docker', ['port', name, '6379/tcp'])).trim().split(':').at(-1)
      await use(`redis://127.0.0.1:${port}`)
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
    await flushRedis(redis)
    await Promise.all(servers.map(server => server.start()))
    await use(servers)
    await Promise.all(servers.map(server => server.stop('SIGKILL')))
    await attachServers(testInfo, servers)
  },

  open: async ({}, use, testInfo) => {
    const pages: Page[] = []
    const consoles: string[] = []
    await use(async (on, { user = 'admin', path = '/editor', ready = true, cuttable = false } = {}) => {
      const context = await on.browser().newContext()
      await context.addCookies([{ name: 'user', value: user, url: on.origin }])
      const page = await context.newPage()
      const index = pages.push(page) - 1
      page.on('console', message => consoles.push(`${Date.now()} window ${index} ${message.type()} ${message.text()}`))
      cuttable && await routeSockets(page)
      await page.goto(`${on.origin}${path}`)
      if (ready) {
        await expect(editor(page)).toBeVisible({ timeout: 20_000 })
        await expect(editor(page)).not.toHaveAttribute('aria-readonly', 'true', { timeout: 20_000 })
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
      await keep(testInfo, 'windows.json', JSON.stringify(windows, null, 1), 'application/json')
      await keep(testInfo, 'consoles.log', consoles.join('\n'), 'text/plain')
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
    await Promise.all(clients.map(async client => (await client).close()))
  },
})
/* eslint-enable no-empty-pattern */

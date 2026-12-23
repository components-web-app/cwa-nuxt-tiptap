import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { expect, test } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import type * as Y from 'yjs'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'

const APP = new URL('./app/', import.meta.url).pathname
const PORT = 4961
const URL_ = `http://127.0.0.1:${PORT}`
let api: ChildProcess
let server: ChildProcess | undefined
const open: BrowserContext[] = []
const serverLog: string[] = []

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const control = (body: object) => fetch('http://127.0.0.1:4950/control', { method: 'POST', body: JSON.stringify(body) }).then(response => response.json())
async function stored() {
  const state = await control({})
  return String((state.draft ?? state.live).html)
}

async function up(file: string, port: number, ready: string, env: Record<string, string> = {}) {
  const child = spawn('node', [file], { cwd: APP, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', NUXT_CWA_COLLABORATION_LOG: 'true', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout!.on('data', (chunk: Buffer) => serverLog.push(...String(chunk).split('\n').filter(Boolean)))
  child.stderr!.on('data', (chunk: Buffer) => serverLog.push(...String(chunk).split('\n').filter(Boolean)))
  for (let tries = 0; tries < 100; tries++) {
    try {
      await fetch(ready, file.includes('fake') ? { method: 'POST', body: '{}' } : {})
      return child
    }
    catch {
      await wait(100)
    }
  }
  throw new Error(`${file} did not start`)
}

const startServer = async (env: Record<string, string> = {}) => {
  serverLog.push(`--- server starting ${new Date().toISOString()}`)
  server = await up('.output/server/index.mjs', PORT, `${URL_}/field`, env)
  serverLog.push(`--- server started ${new Date().toISOString()}`)
}
async function stopServer(signal: NodeJS.Signals = 'SIGTERM') {
  const stopping = server
  server = undefined
  serverLog.push(`--- server stopping ${signal} ${new Date().toISOString()}`)
  if (stopping?.exitCode === null) {
    const exited = new Promise(resolve => stopping.once('exit', resolve))
    stopping.kill(signal)
    await exited
  }
}

test.beforeAll(async () => {
  api = await up('fake-api.mjs', 4950, 'http://127.0.0.1:4950/control')
})

test.afterAll(async () => {
  await stopServer('SIGKILL')
  api.kill('SIGKILL')
})

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    const windows = await Promise.all(open.flatMap(context => context.pages()).map(page => page.evaluate(() => ({
      text: document.querySelector('.ProseMirror')?.textContent,
      editable: document.querySelector('.ProseMirror')?.getAttribute('contenteditable'),
      readonly: document.querySelector('.ProseMirror')?.getAttribute('aria-readonly'),
      notice: document.querySelector('[role="status"]')?.textContent,
      focused: !!document.activeElement?.closest('.ProseMirror'),
      bar: document.querySelector('.cwa-tiptap-status, [data-cwa-tiptap-status]')?.textContent,
    })).catch(error => String(error))))
    const state = await control({}).catch(error => ({ error: String(error) }))
    console.log('FAILED', testInfo.title, JSON.stringify(testInfo.error?.message?.slice(0, 2000)))
    console.log('WINDOWS', JSON.stringify(windows))
    console.log('STORE', JSON.stringify({ live: state.live, draft: state.draft, log: state.log?.slice(-40) }))
    console.log('SERVER', JSON.stringify(serverLog.slice(-80)))
  }
  await Promise.all(open.splice(0).map(context => context.close().catch(() => {})))
})

test.beforeEach(async () => {
  await stopServer('SIGKILL')
  serverLog.length = 0
  await control({ reset: { live: { html: '<p>First</p><p>Last</p>' } }, set: { reword: 'none' } })
  await startServer()
})

async function window(browser: Browser, user = 'admin') {
  const context = await browser.newContext()
  open.push(context)
  await context.addCookies([{ name: 'user', value: user, url: URL_ }])
  const page = await context.newPage()
  await page.goto(`${URL_}/editor`)
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({ timeout: 20_000 })
  return page
}

function text(page: Page) {
  return page.evaluate(() => {
    const copy = document.querySelector('.ProseMirror')!.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.cwa-tiptap-caret').forEach(caret => caret.remove())
    return copy.textContent ?? ''
  })
}

async function typeWords(page: Page, who: string, count: number, at: 'start' | 'end', gap = 0) {
  const words: string[] = []
  await page.locator('.ProseMirror p').nth(at === 'start' ? 0 : -1).click()
  await page.keyboard.press(at === 'start' ? 'Home' : 'End')
  for (let index = 0; index < count; index++) {
    const word = `${who}${String(index).padStart(2, '0')}`
    await page.keyboard.type(at === 'start' ? `${word} ` : ` ${word}`, { delay: 25 })
    words.push(word)
    gap && await wait(gap)
  }
  return words
}

function count(haystack: string, word: string) {
  return haystack.split(new RegExp(`${word}(?!\\d)`)).length - 1
}

async function expectEverywhere(pages: Page[], words: string[], timeout = 20_000) {
  const wrong = async () => {
    const texts = [...await Promise.all(pages.map(text)), await stored()]
    return texts.map(found => words.filter(word => count(found, word) !== 1).map(word => `${word}×${count(found, word)}`))
  }
  await expect.poll(wrong, { timeout }).toEqual([...pages.map(() => []), []]).catch(async (error) => {
    console.log('TEXTS', JSON.stringify([...await Promise.all(pages.map(text)), await stored()]))
    throw error
  })
}

test('two people typing at once keep every word, once, in both windows and the stored text', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser)]
  const words = (await Promise.all([typeWords(a, 'a', 20, 'end'), typeWords(b, 'b', 20, 'start')])).flat()
  await expectEverywhere([a, b], words)
})

test('a second window opening while the first types repeats nothing', async ({ browser }) => {
  const a = await window(browser)
  const typing = typeWords(a, 'a', 30, 'end', 100)
  await wait(1500)
  const b = await window(browser)
  await expectEverywhere([a, b], await typing)
})

test('a window closed mid-word loses none of the words the other types', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser)]
  const typing = typeWords(a, 'a', 20, 'end')
  const theirs = typeWords(b, 'b', 30, 'start').catch(() => [])
  await wait(2500)
  await b.context().close()
  await theirs
  await expectEverywhere([a], await typing)
  expect(count(await stored(), 'b00')).toBe(1)
})

test('a window offline for five seconds while both type keeps everything when it is back', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser)]
  const typing = typeWords(a, 'a', 20, 'end', 150)
  await wait(1000)
  await b.context().setOffline(true)
  const offline = typeWords(b, 'b', 10, 'start')
  await wait(5000)
  await b.context().setOffline(false)
  await expectEverywhere([a, b], [...await typing, ...await offline])
})

test('the server restarting while both type loses nothing, once each window has tried again after its longest wait', async ({ browser }) => {
  test.setTimeout(180_000)
  const [a, b] = [await window(browser), await window(browser)]
  const before = (await Promise.all([typeWords(a, 'a', 8, 'end'), typeWords(b, 'b', 8, 'start')])).flat()
  await stopServer('SIGTERM')
  const during = await typeWords(a, 'c', 5, 'end')
  await startServer()
  const after = await typeWords(b, 'd', 5, 'start')
  await expectEverywhere([a, b], [...before, ...during, ...after], 45_000)
})

test('a server stopped with typing not yet saved saves it before it exits, and names no text as unsaved', async ({ browser }) => {
  await stopServer('SIGKILL')
  await startServer({ NITRO_SHUTDOWN_TIMEOUT: '6000' })
  const a = await window(browser)
  const typed = await typeWords(a, 'a', 2, 'end')
  await stopServer('SIGTERM')
  const kept = await stored()

  expect([typed.map(word => count(kept, word)), serverLog.filter(line => line.includes('stopped before saving'))]).toEqual([[1, 1], []])
})

for (const [api, set] of [['is down', { down: true }], ['answers too slowly', { delay: 20_000 }]] as const) {
  test(`a server stopped with typing it cannot save as the API ${api} exits in time, naming the text`, async ({ browser }) => {
    await stopServer('SIGKILL')
    await startServer({ NITRO_SHUTDOWN_TIMEOUT: '6000' })
    const a = await window(browser)
    await control({ set })
    await typeWords(a, 'a', 2, 'end')
    const asked = Date.now()
    await stopServer('SIGTERM')
    const took = Date.now() - asked
    await control({ set: { down: false, delay: 0 } })

    const named = serverLog.filter(line => /stopped before saving|lost as the text unloads/.test(line))
    expect([took < 12_000, named.length, named.every(line => line.includes(`127.0.0.1:${PORT}/_api/component/html_contents/1#html`))]).toEqual([true, 1, true])
  })
}

test('typing deselected at once while the API is down for 15 seconds shows its save failed on the field, and is stored as its typist once the API is back and the field is selected again', async ({ browser }) => {
  test.setTimeout(90_000)
  const context = await browser.newContext()
  open.push(context)
  await context.addCookies([{ name: 'user', value: 'admin', url: URL_ }])
  const page = await context.newPage()
  await page.goto(`${URL_}/editor?states`)
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('#stored')).toContainText('Last')
  await control({ set: { down: true } })
  const downAt = Date.now()
  await page.locator('.ProseMirror p').last().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' FAIL12345', { delay: 25 })
  await page.locator('#deselect').click()

  await expect(page.locator('#field-state')).toContainText('error', { timeout: 15_000 })
  await wait(Math.max(0, 15_000 - (Date.now() - downAt)))
  await control({ set: { down: false } })
  await page.locator('#deselect').click()

  await expect.poll(stored, { timeout: 20_000 }).toContain('FAIL12345')
  await expect(page.locator('#field-state')).not.toContainText('error')
  expect((await control({})).log.filter((line: string) => line.startsWith('PATCH html 200')).map((line: string) => line.split(' ')[3])).toEqual(['admin'])
})

test('a restored version reaches both windows, and typing after it is kept', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser)]
  const typed = await typeWords(a, 'a', 5, 'end')
  await expectEverywhere([a, b], typed)
  await control({ outside: '<p>An old version</p>' })
  await expect.poll(async () => [await text(a), await text(b), await stored()], { timeout: 20_000 }).toEqual(['An old version', 'An old version', '<p>An old version</p>'])
  const after = await typeWords(b, 'b', 3, 'end')
  await expectEverywhere([a, b], after)
  const now = await text(a)
  expect(typed.filter(word => count(now, word))).toEqual([])
})

test('a restore while two people type asks only them, never the admin who restored: one keeps theirs, which every window then shows, the other loads the restore', async ({ browser }) => {
  const [a, b, restorer] = [await window(browser), await window(browser, 'other'), await window(browser, 'third')]
  const typed = [...await typeWords(a, 'a', 3, 'end'), ...await typeWords(b, 'b', 3, 'start'), ...await typeWords(restorer, 'c', 2, 'end')]
  await expectEverywhere([a, b, restorer], typed)
  await control({ set: { refuse: 1000 } })
  const unsaved = [...await typeWords(a, 'x', 2, 'end'), ...await typeWords(b, 'y', 2, 'start'), ...await typeWords(restorer, 'z', 2, 'end')]
  await control({ outside: '<p>An old version</p>', by: '/_api/users/third' })
  await expect.poll(async () => [await text(a), await text(b), await text(restorer)], { timeout: 3_000 }).toEqual(['An old version', 'An old version', 'An old version'])
  await expect(a.getByTestId('remote-change-keep')).toBeVisible()
  await expect(b.getByTestId('remote-change-accept')).toBeVisible()
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.type('blocked', { delay: 25 })
  await wait(1000)
  expect([await restorer.getByTestId('remote-change').count(), await text(b), await text(a)]).toEqual([0, 'An old version', 'An old version'])
  await b.getByTestId('remote-change-accept').click()
  await expect(b.getByTestId('remote-change')).toHaveCount(0)
  for (const waiting of [b, restorer]) {
    await expect(waiting.locator('.ProseMirror')).toHaveAttribute('aria-readonly', 'true')
    await expect(waiting.locator('.cwa-tiptap-waiting')).toBeVisible()
  }
  await restorer.locator('.ProseMirror p').first().click()
  await restorer.keyboard.type('blocked', { delay: 25 })
  await wait(1000)
  expect([await text(a), await text(b), await text(restorer)]).toEqual(['An old version', 'An old version', 'An old version'])
  await control({ set: { refuse: 0 } })
  await a.getByTestId('remote-change-keep').click()
  await expectEverywhere([a, b, restorer], [...typed, ...unsaved], 40_000)
  await expect.poll(() => Promise.all([a, b, restorer].map(page => page.getByTestId('remote-change').count()))).toEqual([0, 0, 0])
  await expect.poll(() => Promise.all([a, b, restorer].map(page => page.locator('.ProseMirror[contenteditable="true"]:not([aria-readonly])').count()))).toEqual([1, 1, 1])
})

test('a change made elsewhere is saved as somebody connected, never with no cookie, also once the window has closed', async ({ browser }) => {
  const a = await window(browser)
  await control({ outside: '<p>Changed elsewhere</p>' })
  await expect.poll(() => text(a), { timeout: 20_000 }).toBe('Changed elsewhere')
  await a.context().close()
  const b = await window(browser)
  await expect.poll(() => text(b), { timeout: 20_000 }).toBe('Changed elsewhere')
  await wait(3000)

  expect((await control({})).log.filter((line: string) => / 40[13] undefined$/.test(line))).toEqual([])
})

test('a text with nothing new to save unloads as soon as its last window closes, waiting for nobody', async ({ browser }) => {
  const a = await window(browser)
  const typed = await typeWords(a, 'a', 2, 'end')
  await expectEverywhere([a], typed)
  await a.context().close()

  await expect.poll(() => serverLog.filter(line => / (unloaded|waiting) /.test(line)).map(line => line.split(' ')[2]), { timeout: 3_000 }).toEqual(['unloaded'])
})

test('a person who loses access elsewhere while another types on is sent away by the next save, and nothing they type after reaches anyone', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser, 'other')]
  await expectEverywhere([a, b], await typeWords(b, 'b', 3, 'start'))
  const saved = (await control({ set: { users: { admin: true, other: false, visitor: false } } })).log.length
  const typing = typeWords(a, 'a', 40, 'end', 100)
  await wait(1000)
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('Home')
  await b.keyboard.type('Z')
  await wait(4000)
  const late = await typeWords(b, 'late', 3, 'start')

  await expectEverywhere([a], await typing)
  await wait(3000)
  const [seen, kept] = [await text(a), await stored()]
  expect([late.map(word => count(seen, word) + count(kept, word)), (await control({})).log.slice(saved).filter((line: string) => line.includes(' 200 other'))]).toEqual([[0, 0, 0], []])
})

test('a person the server refuses sees their text go read-only at once, not after the socket gives up on it', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser, 'other')]
  await expectEverywhere([a, b], await typeWords(b, 'b', 1, 'start'))
  await control({ set: { users: { admin: true, other: false, visitor: false } } })
  const closed = () => serverLog.filter(line => line.includes(' closed ')).length
  const before = closed()
  await typeWords(b, 'c', 1, 'start')
  await expect.poll(closed, { timeout: 10_000 }).toBe(before + 1)

  await expect(b.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'false', { timeout: 2_000 })
  await expect(a.locator('.ProseMirror')).toHaveAttribute('contenteditable', 'true')
})

test('typing kept in a draft is there again once the text has unloaded and is opened again', async ({ browser }) => {
  await control({ reset: { drafts: true, live: { html: '<p>First</p><p>Last</p>' } }, set: { reword: 'none' } })
  const a = await window(browser)
  const typed = await typeWords(a, 'a', 5, 'end')
  await expectEverywhere([a], typed)
  await a.context().close()
  await wait(4000)

  const b = await window(browser)

  await expectEverywhere([b], typed)
  expect((await control({})).draft).toBeTruthy()
})

test('a publish while both type loses no word typed around it', async ({ browser }) => {
  await control({ reset: { drafts: true, live: { html: '<p>First</p><p>Last</p>' } }, set: { reword: 'none' } })
  const [a, b] = [await window(browser), await window(browser)]
  const first = await typeWords(a, 'f', 2, 'end')
  await expectEverywhere([a, b], first)
  const typing = Promise.all([typeWords(a, 'a', 15, 'end', 150), typeWords(b, 'b', 15, 'start', 150)])
  await wait(1500)
  await control({ publish: true })

  const words = [...first, ...(await typing).flat()]

  await expectEverywhere([a, b], words)
  expect((await control({})).published).toBe(1)
})

test('a publish elsewhere of the draft as it was a save before, while one person types, loses none of their words in either window or the stored text', async ({ browser }) => {
  await control({ reset: { drafts: true, live: { html: '<p>First</p><p>Last</p>' } }, set: { reword: 'none' } })
  const [a, b] = [await window(browser), await window(browser)]
  const typing = typeWords(a, 'a', 30, 'end', 150)
  await expect.poll(async () => (await control({})).draft?.v ?? 0, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
  await control({ publish: 'before' })

  const words = await typing

  await expectEverywhere([a, b], words)
  expect([(await control({})).published, serverLog.filter(line => / outside-change /.test(line))]).toEqual([1, []])
})

test('a state the API refuses as invalid is reported once and tried again only with backoff, never in a loop', async ({ browser }) => {
  const a = await window(browser)
  await expectEverywhere([a], await typeWords(a, 'a', 2, 'end'))
  await control({ set: { invalidState: true } })
  serverLog.length = 0
  const before = (await control({})).log.length

  await typeWords(a, 'b', 10, 'end', 400)
  await wait(4000)

  const refusals = (await control({})).log.slice(before).filter((line: string) => line.includes('state 422'))
  const reported = serverLog.filter(line => line.includes(' failed ') && line.includes('reason=htmlHash'))
  expect([refusals.length > 0 && refusals.length <= 12, reported.length]).toEqual([true, 1])
})

test('a long text crosses whole', async ({ browser }) => {
  const long = Array.from({ length: 400 }, (_, index) => `<p>Paragraph ${index} ${'lorem ipsum dolor sit amet '.repeat(10)}</p>`).join('')
  await control({ reset: { live: { html: long } }, set: { reword: 'none' } })
  const [a, b] = [await window(browser), await window(browser)]
  const words = await typeWords(a, 'a', 3, 'end')
  await expectEverywhere([a, b], [...words, 'Paragraph 0 ', 'Paragraph 399 '])
  expect(long.length).toBeGreaterThan(100_000)
})

test('the other person\'s caret shows in our look, above the first line and in a list, and goes when they leave the field', async ({ browser }) => {
  await control({ reset: { live: { html: '<p>First line of the text</p><ul><li><p>An item</p></li></ul>' } }, set: { reword: 'none' } })
  const [a, b] = [await window(browser), await window(browser)]
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('End')
  const caret = a.locator('.cwa-tiptap-caret')
  await expect(caret).toHaveCount(1)
  const label = a.locator('.cwa-tiptap-caret-label')
  expect(await label.evaluate(element => getComputedStyle(element).borderRadius)).toBe('0px')
  expect(await label.evaluate(element => getComputedStyle(element).font)).toContain('11px')
  await a.screenshot({ path: 'test/e2e/results/caret-first-line.png' })
  await b.locator('.ProseMirror li p').click()
  await expect(caret).toHaveCount(1)
  await a.screenshot({ path: 'test/e2e/results/caret-in-list.png' })
  await b.evaluate(() => (document.activeElement as HTMLElement).blur())
  await expect(caret).toHaveCount(0)
})

test('one socket per tab, and none for a visitor, who loads no editor code or styles', async ({ browser }) => {
  const context = await browser.newContext()
  open.push(context)
  const visitor = await context.newPage()
  const scripts: string[] = []
  let sockets = 0
  visitor.on('response', response => response.url().includes('/_nuxt/') && scripts.push(response.url()))
  visitor.on('websocket', () => sockets++)
  const page = await visitor.goto(`${URL_}/field`)
  await wait(2000)
  const bodies = await Promise.all(scripts.map(async script => (await fetch(script)).text()))
  const styles = [await page!.text(), ...bodies.filter((_, index) => scripts[index]!.endsWith('.css'))]
  expect([sockets, bodies.filter(body => /hocuspocus|yjs|_cwa\/collaboration/i.test(body)).length, styles.filter(style => /\.ProseMirror|cwa-tiptap-caret/.test(style)).length]).toEqual([0, 0, 0])

  const admin = await window(browser)
  let adminSockets = 0
  admin.on('websocket', () => adminSockets++)
  await admin.goto(`${URL_}/editor?two`)
  await expect(admin.locator('.ProseMirror[contenteditable="true"]')).toHaveCount(2, { timeout: 20_000 })
  expect(adminSockets).toBe(1)
})

function siteClient(site: string, named = site) {
  const headers = { 'origin': `http://${site}`, 'x-forwarded-host': site, 'cookie': 'user=admin' }
  const Socket = class extends WebSocket {
    constructor(url: string) {
      super(url, { headers } as never)
    }
  }
  const websocketProvider = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${PORT}/_cwa/collaboration`, WebSocketPolyfill: Socket })
  let refused = false
  const provider = new HocuspocusProvider({ websocketProvider, name: `${named}/_api/component/html_contents/1#html`, onAuthenticationFailed: () => refused = true })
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
        const text = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText
        text.insert(text.length, words)
      })
    },
    close() {
      provider.destroy()
      websocketProvider.destroy()
    },
  }
}

test('two sites served by one server never share a text, even with the same address for it, and each site\'s calls name it', async () => {
  const [a, alsoA, b] = [siteClient('demo-a.test'), siteClient('demo-a.test'), siteClient('demo-b.test')]
  try {
    await Promise.all([a.synced(), alsoA.synced(), b.synced()])
    a.type(' Apart')
    await expect.poll(alsoA.text, { timeout: 5_000 }).toContain('Apart')
    await wait(3000)
    expect(b.text()).not.toContain('Apart')
    const sites = (await control({})).sites as string[]
    expect([sites.includes('GET state demo-a.test'), sites.includes('GET state demo-b.test'), sites.filter(line => !/ demo-[ab]\.test$/.test(line))]).toEqual([true, true, []])
  }
  finally {
    [a, alsoA, b].forEach(client => client.close())
  }
})

test('a connection may not open another site\'s text', async () => {
  const intruder = siteClient('demo-a.test', 'demo-b.test')
  try {
    await expect.poll(intruder.refused, { timeout: 10_000 }).toBe(true)
  }
  finally {
    intruder.close()
  }
})

test('the site\'s calls for a text name its site when joining, saving and checking again later', async ({ browser }) => {
  const page = await window(browser)
  await expectEverywhere([page], await typeWords(page, 'a', 2, 'end'))
  await wait(3000)
  const before = (await control({})).sites as string[]
  await wait(21_000)
  const after = (await control({})).sites as string[]

  expect([before.some(line => line.startsWith('PATCH html')), after.slice(before.length).filter(line => line.startsWith('GET state')).length > 0, after.filter(line => !line.endsWith(' 127.0.0.1:4961'))]).toEqual([true, true, []])
})

test('a text held by one window\'s Publish is read-only in every other window, showing why, keeps every word typed before and during the hold, in order, at the typist\'s caret, and is editable again once released', async ({ browser }) => {
  const pages = [await window(browser), await window(browser)]
  const publishing = siteClient('127.0.0.1:4961')
  try {
    await publishing.synced()
    const typing = typeWords(pages[1]!, 'b', 16, 'end')
    await wait(500)
    publishing.hold('publishing')
    const words = await typing
    for (const page of pages) {
      await expect(page.locator('.ProseMirror')).toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
      await expect(page.locator('.cwa-tiptap-held')).toHaveText('Publishing… What you type goes in once it is done.')
    }
    const duringHold = await text(pages[1]!)
    const focused = await pages[1]!.evaluate(() => !!document.activeElement?.closest('.ProseMirror'))
    publishing.hold(false)

    for (const page of pages) {
      await expect(page.locator('.ProseMirror')).not.toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
      await expect(page.locator('.cwa-tiptap-held')).toHaveCount(0)
    }
    const shown = `${duringHold.slice(0, duringHold.indexOf(' b00'))} ${words.join(' ')}`
    for (const page of pages) {
      await expect.poll(() => text(page), { timeout: 10_000 }).toBe(shown)
    }
    await expect.poll(async () => (await stored()).replace(/<[^>]+>/g, ''), { timeout: 20_000 }).toBe(shown)
    await pages[1]!.keyboard.type(' after', { delay: 25 })
    await expect.poll(() => text(pages[0]!), { timeout: 10_000 }).toBe(`${shown} after`)
    expect([focused, duringHold.includes('b00'), await text(pages[0]!)]).toEqual([true, true, `${shown} after`])
    await expect.poll(async () => (await stored()).replace(/<[^>]+>/g, ''), { timeout: 20_000 }).toBe(`${shown} after`)
    await control({ set: { refuse: 1000 } })
    await pages[1]!.keyboard.type(' unsaved', { delay: 25 })
    await expect.poll(() => text(pages[0]!), { timeout: 10_000 }).toBe(`${shown} after unsaved`)
    await control({ outside: '<p>An old version</p>', by: '/_api/users/third' })
    await expect(pages[1]!.getByTestId('remote-change-keep')).toBeVisible({ timeout: 10_000 })
    await expect(pages[0]!.locator('.cwa-tiptap-waiting')).toBeVisible()
    await control({ set: { refuse: 0 } })
  }
  finally {
    publishing.close()
  }
})

test('a Publish held and flushed by one window while two others type keeps every word either shows, published or in the next draft', async ({ browser }) => {
  await control({ reset: { drafts: true, live: { html: '<p>First</p><p>Last</p>' } }, set: { reword: 'none' } })
  const [a, b] = [await window(browser), await window(browser)]
  const first = await typeWords(a, 'f', 2, 'end')
  await expectEverywhere([a, b], first)
  const publishing = siteClient('127.0.0.1:4961')
  try {
    await publishing.synced()
    const typing = Promise.all([typeWords(a, 'a', 24, 'end', 150), typeWords(b, 'b', 24, 'start', 150)])
    await wait(2000)
    publishing.hold('publishing')
    await publishing.flush('f')
    const seen = [await text(a), await text(b)].join(' ')
    await control({ publish: true })
    publishing.hold(false)
    const typed = (await typing).flat()
    const kept = typed.filter(word => count(seen, word) === 1 || typed.indexOf(word) % 24 >= 20)

    await expectEverywhere([a, b], [...first, ...kept])
    expect((await control({})).published).toBe(1)
  }
  finally {
    publishing.close()
  }
})

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { expect, test } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'

const APP = new URL('./app/', import.meta.url).pathname
const PORT = 4961
const URL_ = `http://127.0.0.1:${PORT}`
let api: ChildProcess
let server: ChildProcess | undefined
const open: BrowserContext[] = []

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const control = (body: object) => fetch('http://127.0.0.1:4950/control', { method: 'POST', body: JSON.stringify(body) }).then(response => response.json())
async function stored() {
  const state = await control({})
  return String((state.draft ?? state.live).html)
}

async function up(file: string, port: number, ready: string) {
  const child = spawn('node', [file], { cwd: APP, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' })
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

const startServer = async () => server = await up('.output/server/index.mjs', PORT, `${URL_}/field`)
async function stopServer(signal: NodeJS.Signals = 'SIGTERM') {
  const stopping = server
  server = undefined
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

test.afterEach(async () => {
  await Promise.all(open.splice(0).map(context => context.close().catch(() => {})))
})

test.beforeEach(async () => {
  await stopServer('SIGKILL')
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

async function expectEverywhere(pages: Page[], words: string[]) {
  const wrong = async () => {
    const texts = [...await Promise.all(pages.map(text)), await stored()]
    return texts.map(found => words.filter(word => count(found, word) !== 1).map(word => `${word}×${count(found, word)}`))
  }
  await expect.poll(wrong, { timeout: 20_000 }).toEqual([...pages.map(() => []), []]).catch(async (error) => {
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

test('the server restarting while both type loses nothing', async ({ browser }) => {
  const [a, b] = [await window(browser), await window(browser)]
  const before = (await Promise.all([typeWords(a, 'a', 8, 'end'), typeWords(b, 'b', 8, 'start')])).flat()
  await stopServer('SIGTERM')
  const during = await typeWords(a, 'c', 5, 'end')
  await startServer()
  const after = await typeWords(b, 'd', 5, 'start')
  await expectEverywhere([a, b], [...before, ...during, ...after])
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

test('one socket per tab, and none for a visitor, who loads no editor code', async ({ browser }) => {
  const context = await browser.newContext()
  open.push(context)
  const visitor = await context.newPage()
  const scripts: string[] = []
  let sockets = 0
  visitor.on('response', response => response.url().includes('/_nuxt/') && scripts.push(response.url()))
  visitor.on('websocket', () => sockets++)
  await visitor.goto(`${URL_}/field`)
  await wait(2000)
  const bodies = await Promise.all(scripts.map(async script => (await fetch(script)).text()))
  expect([sockets, bodies.filter(body => /hocuspocus|yjs|_cwa\/collaboration/i.test(body)).length]).toEqual([0, 0])

  const admin = await window(browser)
  let adminSockets = 0
  admin.on('websocket', () => adminSockets++)
  await admin.goto(`${URL_}/editor?two`)
  await expect(admin.locator('.ProseMirror[contenteditable="true"]')).toHaveCount(2, { timeout: 20_000 })
  expect(adminSockets).toBe(1)
})

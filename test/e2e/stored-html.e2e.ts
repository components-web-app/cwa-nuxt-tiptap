import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { expect, test } from '@playwright/test'

const APP = new URL('./app/', import.meta.url).pathname
const PORT = 4962
let server: ChildProcess

const fixtures = (): string[] => JSON.parse(readFileSync(new URL('./stored-html-fixtures.json', import.meta.url), 'utf8'))

test.beforeAll(async () => {
  server = spawn('node', ['.output/server/index.mjs'], { cwd: APP, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: 'ignore' })
  await expect.poll(() => fetch(`http://127.0.0.1:${PORT}/editor-html`).then(response => response.ok, () => false), { timeout: 20_000 }).toBe(true)
})

test.afterAll(() => {
  server.kill('SIGKILL')
})

test('the server stores each text exactly as the browser\'s editor would have, but for an attribute\'s escaped <', async ({ page }) => {
  const all = fixtures()
  await page.goto(`http://127.0.0.1:${PORT}/editor-html`)
  await page.waitForFunction(() => 'editorHtml' in window)
  const browser = await page.evaluate(html => (window as unknown as { editorHtml: (all: string[]) => (string | null)[] }).editorHtml(html), all)
  const stored = await (await fetch(`http://127.0.0.1:${PORT}/stored-html`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(all) })).json() as (string | null)[]

  const differ = all.flatMap((html, index) => stored[index] === browser[index] ? [] : [{ html, browser: browser[index], stored: stored[index] }])
  expect([all.length, differ]).toEqual([126, [{ html: '<p><a href="/a?x=<b>&quot;">q</a></p>', browser: '<p><a href="/a?x=&lt;b&gt;&quot;">q</a></p>', stored: '<p><a href="/a?x=<b>&quot;">q</a></p>' }]])
})

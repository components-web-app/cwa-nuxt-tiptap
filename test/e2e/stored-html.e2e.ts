import { readFileSync } from 'node:fs'
import { expect, test } from './fixtures'

const fixtures = (): string[] => JSON.parse(readFileSync(new URL('./stored-html-fixtures.json', import.meta.url), 'utf8'))

test('the server stores each text exactly as the browser\'s editor would have, but for an attribute\'s escaped <', async ({ page, site }) => {
  const all = fixtures()
  await page.goto(`${site.origin}/editor-html`)
  await page.waitForFunction(() => 'editorHtml' in window)
  const browser = await page.evaluate(html => (window as unknown as { editorHtml: (all: string[]) => (string | null)[] }).editorHtml(html), all)
  const stored = await (await fetch(`${site.origin}/stored-html`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(all) })).json() as (string | null)[]

  const differ = all.flatMap((html, index) => stored[index] === browser[index] ? [] : [{ html, browser: browser[index], stored: stored[index] }])
  expect([all.length, differ]).toEqual([126, [{ html: '<p><a href="/a?x=<b>&quot;">q</a></p>', browser: '<p><a href="/a?x=&lt;b&gt;&quot;">q</a></p>', stored: '<p><a href="/a?x=<b>&quot;">q</a></p>' }]])
})

import { chromium } from '/Users/danielwest/Documents/GitHub/_CWA/cwa-nuxt-3-module/node_modules/playwright/index.mjs'
import { api, control, server, stopAll, storedHtml, until, wait } from './lib.mjs'

await api(); await control({ set: { users: { admin: true, other: true } } }); let s = await server(4961)
const browser = await chromium.launch({ executablePath: '/Users/danielwest/Library/Caches/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-mac-arm64/chrome-headless-shell' })
try {
  async function open(user) { const c = await browser.newContext(); user && await c.addCookies([{ name: 'user', value: user, url: 'http://127.0.0.1:4961' }]); const p = await c.newPage(); const seen = { js: [], ws: 0 }; p.on('response', r => r.url().includes('/_nuxt/') && seen.js.push(r.url())); p.on('websocket', () => seen.ws++); p.seen = seen; return p }
  const v = await open(); await v.goto('http://127.0.0.1:4961/field'); await wait(1500)
  const bodies = await Promise.all(v.seen.js.map(async u => [u, await (await fetch(u)).text()]))
  console.log('visitor: files', bodies.length, 'bytes', bodies.reduce((n, [, b]) => n + b.length, 0), 'sockets', v.seen.ws, '| mention hocuspocus/ProseMirror/yjs/collaboration:', bodies.filter(([, b]) => /hocuspocus|ProseMirror|yjs|_cwa\/collaboration/i.test(b)).length)
  const [a, b] = [await open('admin'), await open('other')]
  for (const p of [a, b]) { p.on('pageerror', e => console.log('pageerror', e.message)); await p.goto('http://127.0.0.1:4961/trial'); await p.waitForFunction(() => window.trial?.provider.synced, null, { timeout: 15000 }) }
  // two real windows
  await a.evaluate(() => window.trial.editor.commands.focus('end')); await b.evaluate(() => window.trial.editor.commands.focus('start'))
  const wa = Array.from({ length: 25 }, (_, i) => `a${String(i).padStart(3, '0')}`), wb = wa.map(w => w.replace('a', 'b'))
  await Promise.all([a.keyboard.type(' ' + wa.join(' '), { delay: 30 }), b.keyboard.type(wb.join(' ') + ' ', { delay: 33 })])
  await until(async () => { const h = await storedHtml(); return [...wa, ...wb].every(w => h.includes(w)) }, 5000); await wait(600)
  const texts = [await a.evaluate(() => window.trial.editor.getText()), await b.evaluate(() => window.trial.editor.getText()), await storedHtml()]
  console.log('TEXTS', JSON.stringify(texts)); console.log('Chromium, two windows typing: ', texts.map((t, i) => `${['A', 'B', 'stored'][i]} lost ${[...wa, ...wb].filter(w => !t.includes(w)).length}/50 repeated ${[...wa, ...wb].filter(w => t.split(w).length > 2).length}`).join(' | '))
  console.log('window learns:', await a.textContent('#status'))
  // byte identity: what the server stores against what this browser's own getHTML gives
  const { readFixtures } = await import('./fixtures.mjs'); const fixtures = readFixtures(); await control({ set: { reword: 'none' } })
  let same = 0; const differ = []
  const chrome = await a.evaluate(all => all.map(h => window.trial.plain(h)), fixtures)
  for (const [i, h] of fixtures.entries()) { const r = await fetch('http://127.0.0.1:4961/trial-html', { method: 'POST', body: h }); const t = JSON.parse(await r.text()); t === chrome[i] ? same++ : differ.push([h, chrome[i], t]) }
  console.log(`byte-identical HTML: ${same}/${fixtures.length}`); differ.slice(0, 12).forEach(d => console.log('  ', JSON.stringify(d)))
}
catch (e) { console.log(e) }
await browser.close(); stopAll(); process.exit()

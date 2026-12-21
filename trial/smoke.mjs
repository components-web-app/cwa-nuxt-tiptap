import { chromium } from '@playwright/test'
import { api, server, stopAll, wait, control } from './lib.mjs'

await api(); await control({ reset: {} }); await server(4961)
const browser = await chromium.launch()
const context = await browser.newContext(); await context.addCookies([{ name: 'user', value: 'admin', domain: '127.0.0.1', path: '/' }])
const logs = []
const open = async () => { const p = await context.newPage(); p.on('console', m => logs.push(m.text().slice(0, 160))); p.on('pageerror', e => logs.push('ERR ' + e.message.slice(0, 200))); await p.goto('http://127.0.0.1:4961/editor'); return p }
const a = await open(); await wait(3000)
console.log('A editable', await a.locator('.ProseMirror').getAttribute('contenteditable'), await a.locator('.ProseMirror').innerText())
await a.locator('.ProseMirror').click(); await a.keyboard.press('End'); await a.keyboard.type(' hello', { delay: 30 })
const b = await open(); await wait(3000)
console.log('B sees', JSON.stringify(await b.locator('.ProseMirror').innerText()))
await b.locator('.ProseMirror').click(); await b.keyboard.press('End'); await b.keyboard.type(' world', { delay: 30 })
await wait(2500)
console.log('A sees', JSON.stringify(await a.locator('.ProseMirror').innerText()), '| stored', (await control({})).live.html, '| carets', await a.locator('.collaboration-carets__caret').count())
console.log(logs.filter(l => !/Mercure|%c|CORS|ERR_FAILED/.test(l)).slice(0, 10).join('\n'))
await browser.close(); stopAll(); process.exit()

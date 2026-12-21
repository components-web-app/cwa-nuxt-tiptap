import { api, client, control, report, server, stopAll, storedHtml, until, wait } from './lib.mjs'
await api(); const s = await server(4961)
try {
  const v = client(4961, 'visitor'), n = client(4961, ''), x = client(4961, 'admin', { origin: 'https://evil.example' }), bad = client(4961, 'admin', { name: '/../me#html' })
  const a = client(4961), b = client(4961, 'other')
  await until(() => a.synced && b.synced); await wait(500)
  console.log('admin joined', a.synced, b.synced, '| non-admin', v.refused, v.synced, '| visitor', n.refused, n.synced, '| cross-site synced', x.synced, '| bad name', bad.refused, bad.synced)
  ;[v, n, x, bad].forEach(c => c.crash())
  await Promise.all([a.type('a', 25), b.type('b', 25, 30, true)])
  const words = [...a.typed, ...b.typed]
  await wait(1500)
  report('both type at once', words, { A: a.text(), B: b.text(), stored: await storedHtml() })
  const t = b.type('k', 1); await wait(75); const had = b.text(); b.crash(); await t; await wait(1500)
  console.log('killed mid-word: B had typed', JSON.stringify(had.match(/k\d*/)?.[0]), 'stored has', JSON.stringify((await storedHtml()).match(/k\d*/)?.[0]))
  a.drop(); await a.type('o', 5); const c = client(4961, 'other'); await until(() => c.synced); await c.type('m', 5); a.back(); await wait(2500)
  report('offline typing, then reconnect', [...words, ...a.typed.slice(25), ...c.typed], { A: a.text(), C: c.text(), stored: await storedHtml() })
  console.log('last status', a.messages.at(-1), (await control({})).log.filter(l => l.includes('412')).length, '412s'); 
} catch (e) { console.log(e) }
console.log(s.out.replace(/\n\s+at .*/g, '').slice(0, 1500)); stopAll(); process.exit()

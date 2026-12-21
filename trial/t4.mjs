import { api, client, control, report, server, stopAll, storedHtml, until, wait } from './lib.mjs'

await api(); let s1, s2
async function round(name, { reset = {}, set, hear = true, n = 15 } = {}, during) {
  s1?.kill('SIGKILL'); s2?.kill('SIGKILL'); await wait(100); await control({ reset, set }); [s1, s2] = await Promise.all([server(4961), server(4962)])
  const a = client(4961, 'admin', { hear }), b = client(4962, 'other', { hear })
  await until(() => a.synced && b.synced, 15000)
  let seen; const watch = until(() => { if (!seen && a.typed[0] && b.text().includes('a000')) seen = Date.now(); return seen }, 12000); const t = Date.now()
  await Promise.all([a.type('a', n), b.type('b', n, 33, true), during?.()]); const t0 = Date.now()
  const words = [...a.typed, ...b.typed]
  const all = await until(async () => { const h = await storedHtml(); return words.every(w => h.includes(w) && a.text().includes(w) && b.text().includes(w)) }, name.startsWith('restore') ? 3000 : hear ? 12000 : 3500); const took = Date.now() - t0; await wait(600)
  report(name, words, { 'editor 1': a.text(), 'editor 2': b.text(), 'stored': await storedHtml() })
  const c = await control({}); console.log(`   everywhere ${all ? took + ' ms after the last key' : 'NO'} | first word crossed after ${seen ? seen - t : '-'} ms | 412s ${c.log.filter(l => l.includes('412')).length} | hash length ${c.state.htmlHash.length}`)
  const out = { a, b, stored: await storedHtml() }; a.crash(); b.crash(); return out
}
try {
  let first
  for (const delay of [[0, 400], [0, 400], [100, 900], [100, 900]]) await round(`stress ${delay}`, { set: { delay, reword: 'tidy' }, n: 25 })
  let o = await round('restore of its own earlier save', { n: 12 }, async () => { await until(async () => { first = await storedHtml(); return first.includes('a002') }); await wait(3000); await control({ outside: first }) })
  await wait(1000); console.log('   restored to', first, '-> stored', await storedHtml())
}
catch (e) { console.log(e) }
console.log([...new Set((s1.out + s2.out).split('\n').filter(l => /rror/.test(l)))].slice(0, 6).join('\n').slice(0, 800)); stopAll(); process.exit()

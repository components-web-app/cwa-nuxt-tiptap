import { api, client, control, report, server, stopAll, storedHtml, until, wait } from './lib.mjs'

await api(); let s = await server(4961)
async function round(name, opts, during, { n = 15, after = 1200 } = {}) {
  s.kill('SIGKILL'); await wait(100); await control({ reset: opts.reset ?? {}, set: opts.set }); s = await server(4961)
  const a = client(4961), b = client(4961, 'other')
  const ok = await until(() => a.synced && b.synced, 12000)
  const jobs = [a.type('a', n), b.type('b', n, 33, true)]
  await during?.({ a, b }); await Promise.all(jobs)
  const words = [...a.typed, ...b.typed]; const t0 = Date.now(); const all = await until(async () => { const h = await storedHtml(); return words.every(w => h.includes(w)) }, name.startsWith('restore an') ? after : 15000)
  const took = Date.now() - t0; await wait(700); const c = await control({})
  if (!ok) console.log('NOT JOINED')
  report(name, words, { A: a.text(), B: b.text(), stored: await storedHtml() })
  console.log(`   everything stored ${all ? took + ' ms after the last key' : 'NO'}`)
  const out = { text: a.text(), stored: await storedHtml(), c, a, b, words }
  a.crash(); b.crash(); await wait(700); return out
}
try {
  await round('API slow (300-1500 ms, uneven)', { set: { delay: [300, 1500] } }, undefined, { after: 6000 })
  await round('API refuses 3 saves (500)', { set: { refuse: 3 } }, undefined, { after: 5000 })
  await round('API down for 2 s mid-typing', {}, async () => { await wait(700); await control({ set: { down: true } }); await wait(2000); await control({ set: { down: false } }) }, { after: 6000 })
  await round('API rewords (quotes, br)', { reset: { live: { html: '<p>S <a target="_blank" rel="noopener noreferrer" href="/x">l"k</a><br>next "line" </p>' } } })
  const d = await round('first save makes a draft', { reset: { drafts: true } }); console.log('   live untouched', d.c.live.html, '| draft v', d.c.draft?.v)
  const q = await round('API drops a letter from words (Q)', { reset: { live: { html: '<p>Quiet Q</p>' } }, set: { reword: 'drop' } }); console.log('   editors', q.text.includes('Q'), 'stored', q.stored.includes('Q'))
  let o = await round('outside change (typing in 1st paragraph)', { reset: { live: { html: '<p>Start</p><p>Second</p>' } } }, async () => { await wait(1500); const h = await storedHtml(); await control({ outside: h.replace('Second', 'OUTSIDE') }) })
  console.log('   outside kept in editor', o.text.includes('OUTSIDE'), 'stored', o.stored.includes('OUTSIDE'), 'times', o.stored.split('OUTSIDE').length - 1)
  let first; o = await round('restore an earlier version', {}, async () => { await wait(1300); first = await storedHtml(); await wait(1300); await control({ outside: '<p>RESTORED</p>' }) })
  const kept = o.words.filter(w => o.stored.includes(w)); console.log('   stored', o.stored.slice(0, 160)); console.log('   (words typed before the restore are meant to go) kept', kept.length, 'editors agree', o.a.text() === o.b.text())
  o = await round('restore of a text it saved itself', {}, async ({ a, b }) => { await wait(1000); first = await storedHtml(); await wait(1500) }, { after: 1500 })
}
catch (e) { console.log(e) }
try {
  await control({ reset: {} }); const a = client(4961), b = client(4961, 'other'); await until(() => a.synced && b.synced)
  await Promise.all([a.type('a', 5), b.type('b', 5, 30, true)]); s.kill('SIGTERM')
  const code = await new Promise(r => s.on('exit', r)); await wait(100)
  report(`SIGTERM with unsaved typing (exit ${code})`, [...a.typed, ...b.typed], { stored: await storedHtml() })
  const t = a.type('d', 6); s = await server(4961); await t; await until(() => a.provider.synced && b.provider.synced, 5000); await wait(2500)
  report('typing on through the restart', [...a.typed, ...b.typed], { A: a.text(), B: b.text(), stored: await storedHtml() })
  await a.type('e', 3); s.kill('SIGKILL'); await wait(300); s = await server(4961); await wait(3500)
  report('server killed outright, then back', [...a.typed, ...b.typed], { A: a.text(), B: b.text(), stored: await storedHtml() })
  // access removed
  await control({ set: { users: { admin: true, other: false } } }); await b.type('z', 3); await a.type('y', 2); await wait(1500)
  report('B loses access while typing', [...a.typed, ...b.typed], { A: a.text(), stored: await storedHtml() }); console.log('   B still connected', b.provider.synced, 'refused', b.refused, b.socket.status)
}
catch (e) { console.log(e) }
console.log([...new Set(s.out.split('\n').filter(l => /rror/.test(l)))].slice(0, 8).join('\n').slice(0, 1200)); stopAll(); process.exit()

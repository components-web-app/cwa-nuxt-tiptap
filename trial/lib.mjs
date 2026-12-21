import { spawn } from 'node:child_process'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import * as Y from 'yjs'
import WebSocket from 'ws'

export const wait = ms => new Promise(r => setTimeout(r, ms))
export const control = o => fetch('http://127.0.0.1:4950/control', { method: 'POST', body: JSON.stringify(o) }).then(r => r.json())
const dir = new URL('.', import.meta.url).pathname
const children = []
export async function start(file, port, env = {}) {
  const p = spawn('node', [file], { cwd: dir, env: { ...process.env, PORT: port, HOST: '127.0.0.1', ...env } })
  p.out = ''; p.stdout.on('data', d => p.out += d); p.stderr.on('data', d => p.out += d)
  children.push(p)
  for (let i = 0; i < 60; i++) {
    try { await fetch(`http://127.0.0.1:${port}/${file.includes('fake') ? 'control' : 'field'}`, file.includes('fake') ? { method: 'POST', body: '{}' } : {}); return p }
    catch { await wait(200) }
  }
  throw new Error('no start ' + p.out)
}
export const server = port => start('.output/server/index.mjs', port)
export const api = () => start('fake-api.mjs', 4950)
export const stopAll = () => children.forEach(c => c.kill('SIGKILL'))
export function client(port, user = 'admin', { origin = `http://127.0.0.1:${port}`, hear = true, name = '/_api/component/html_contents/1#html' } = {}) {
  class WS extends WebSocket { constructor(u, p) { super(u, p, { headers: { ...(user ? { cookie: `user=${user}` } : {}), ...(origin ? { origin } : {}) } }) } }
  const document = new Y.Doc()
  const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/_cwa/collaboration`, WebSocketPolyfill: WS, delay: 200, maxDelay: 1000, minDelay: 200 })
  const c = { document, socket, synced: false, refused: false, messages: [], typed: [] }
  c.provider = new HocuspocusProvider({ websocketProvider: socket, name, document, token: 'cookie', onSynced: () => c.synced = true, onAuthenticationFailed: () => c.refused = true, onStateless: ({ payload }) => c.messages.push(payload) })
  c.provider.attach()
  const para = () => document.getXmlFragment('default').get(0)
  const at = () => { const p = para(); let t = p.get(0); if (!t) { t = new Y.XmlText(); p.insert(0, [t]) } return t }
  c.text = () => document.getXmlFragment('default').toString().replace(/<[^>]+>/g, ' ')
  c.type = async (who, words, gap = 30, front = false) => { for (let i = 0; i < words; i++) { const w = `${who}${String(i).padStart(3, '0')} `; c.typed.push(w.trim()); let pos = front ? 0 : at().length; for (const ch of w) { const t = at(); const cursor = Math.min(c.rel ? Y.createAbsolutePositionFromRelativePosition(c.rel, document)?.index ?? pos : pos, t.length); t.insert(cursor, ch); c.rel = Y.createRelativePositionFromTypeIndex(t, cursor + 1, -1); await wait(gap) } } }
  if (hear) { const ac = new AbortController(); c.stopHearing = () => ac.abort(); fetch('http://127.0.0.1:4950/events', { signal: ac.signal }).then(async (r) => { for await (const chunk of r.body) if (new TextDecoder().decode(chunk).includes('data')) c.synced && c.provider.sendStateless('refresh') }).catch(() => {}) }
  c.crash = () => { socket.shouldConnect = false; c.stopHearing?.(); socket.webSocket?.terminate?.() }
  c.drop = () => { socket.shouldConnect = false; socket.webSocket?.terminate?.() }
  c.back = () => { socket.shouldConnect = true; socket.connect() }
  return c
}
export async function until(f, ms = 8000) { for (const end = Date.now() + ms; Date.now() < end;) { if (await f()) return true; await wait(50) } return false }
export function score(words, texts) { return Object.entries(texts).map(([n, t]) => { const lost = words.filter(w => !(t ?? '').includes(w)); const rep = words.filter(w => (t ?? '').split(w).length > 2); return `${n}: lost ${lost.length}/${words.length}${lost.length ? ' ' + lost.slice(0, 4) : ''} repeated ${rep.length}` }).join(' | ') }
export const storedHtml = async () => { const s = await control({}); return (s.draft ?? s.live).html }
export function report(name, words, texts) { console.log(`${name.padEnd(44)} ${score(words, texts)}`) }

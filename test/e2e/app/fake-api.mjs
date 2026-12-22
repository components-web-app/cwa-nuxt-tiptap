// A stand-in for the CWA API: versions, If-Match, drafts, refusals, delays, rewording, and a stream of changes.
import http from 'node:http'

const P = '/_api', LIVE = `${P}/component/html_contents/1`, DRAFT = `${P}/component/html_contents/1d`
let S
const reset = (o = {}) => { S = { live: { html: '<p>Start</p>', v: 1, ...o.live }, draft: undefined, state: undefined, users: { admin: true, other: true, third: true, visitor: false }, delay: 0, down: false, refuse: 0, reword: 'tidy', log: [], sites: [], drafts: !!o.drafts, sv: 0 } }
reset()
const listeners = new Set()
const tidy = h => h === null || h === undefined ? h : S.reword === 'tidy' ? h.replaceAll('<br>', '<br />').replaceAll('"', '&#34;').replace(/=&#34;(.*?)&#34;/g, '="$1"').replaceAll('&nbsp;', '\u00a0') : S.reword === 'drop' ? h.replaceAll('Q', '') : h
const item = d => ({ '@id': d ? DRAFT : LIVE, '@type': 'HtmlContent', 'html': (d ? S.draft : S.live).html, '_metadata': { version: (d ? S.draft : S.live).v } })
const state = () => ({ '@id': `${P}/_/collaboration_states/1`, 'state': S.state.state, 'htmlHash': S.state.htmlHash, '_metadata': { version: S.state.v } })
const changed = (who, by) => listeners.forEach(res => res.write(`data: ${JSON.stringify({ who, ...(by && { resource: { ...item(!!S.draft), _metadata: { ...item(!!S.draft)._metadata, lastWrite: { userId: by, clientId: 'restore', at: new Date().toISOString() } } } }) })}\n\n`))
http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c
  const url = new URL(req.url, 'http://x'); const send = (c, b) => { res.writeHead(c, { 'content-type': 'application/ld+json' }); res.end(JSON.stringify(b ?? {})) }
  if (url.pathname === '/control') { const o = JSON.parse(body || '{}'); o.reset && reset(o.reset); Object.assign(S, o.set); if ('outside' in o) { const t = S.draft ?? S.live; t.html = o.outside; t.v++; changed('outside', o.by) } if (o.publish && S.draft) { S.live = { html: o.publish === 'before' ? S.before : S.draft.html, v: S.live.v + 1 }; S.draft = undefined; S.published = (S.published ?? 0) + 1; changed('publish') } return send(200, { published: S.published ?? 0, live: S.live, draft: S.draft, state: S.state && { v: S.state.v, htmlHash: S.state.htmlHash }, log: S.log, sites: S.sites }) }
  if (url.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); listeners.add(res); req.on('close', () => listeners.delete(res)); return }
  if (S.down) return req.socket.destroy()
  const path = url.pathname.replace(P, ''); const user = /user=(\w+)/.exec(req.headers.cookie ?? '')?.[1]
  if (path.startsWith('/_/collaboration_states') || (req.method !== 'GET' && path.startsWith('/component/'))) S.sites.push(`${req.method} ${path.startsWith('/_/') ? 'state' : 'html'} ${req.headers['x-site'] ?? '-'}`)
  const delay = typeof S.delay === 'number' ? S.delay : S.delay[0] + Math.random() * (S.delay[1] - S.delay[0])
  if (delay) await new Promise(r => setTimeout(r, delay))
  const write = req.method !== 'GET'; const no = (c) => { S.log.push(`${req.method} ${path} ${c} ${user}`); return send(c) }
  if (path === '/component/html_contents/1' || path === '/component/html_contents/1d') {
    const d = !!S.draft
    if (path.endsWith('1d') && !d) return no(404)
    if (!write) return send(200, item(d && user && S.users[user]))
    if (!user) return no(401); if (!S.users[user]) return no(403)
    if (S.refuse > 0) { S.refuse--; return no(500) }
    const t = d ? S.draft : S.live
    if (req.headers['if-match'] && req.headers['if-match'] !== `"${t.v}"`) { S.log.push(`PATCH html 412 ${user}`); return send(412, item(d)) }
    if (S.drafts && !d) S.draft = { html: S.live.html, v: 0 }
    const w = S.draft ?? S.live
    if ('html' in JSON.parse(body)) { S.before = w.html; w.html = tidy(JSON.parse(body).html) } w.v++
    S.log.push(`PATCH html 200 ${user} ${req.headers['x-cwa-client-id']?.slice(0, 4)}`); send(200, item(!!S.draft)); return changed('server')
  }
  if (path === '/me') return user && S.users[user] ? send(200, { '@id': `${P}/users/${user}`, 'username': user, 'roles': ['ROLE_ADMIN'] }) : no(401)
  if (path.startsWith('/_/collaboration_states')) {
    if (!user) return no(401); if (!S.users[user]) return no(403)
    if (!write) return send(200, { member: S.state ? [state()] : [] })
    const b = JSON.parse(body)
    const invalid = [...(S.invalidState ? [['htmlHash', 'This value is too long. It should have 255 characters or less.']] : []), ...(b.htmlHash === null || b.htmlHash === undefined ? [['htmlHash', 'This value should not be null.']] : String(b.htmlHash).length > 255 ? [['htmlHash', 'This value is too long. It should have 255 characters or less.']] : []), ...(!b.state ? [['state', 'This value should not be blank.']] : String(b.state).length > 8388608 ? [['state', 'This value is too long.']] : []), ...(req.method === 'POST' && (!b.field || String(b.field).length > 255) ? [['field', 'This value should not be blank.']] : [])]
    if (invalid.length) { S.log.push(`${req.method} state 422 ${user}`); return send(422, { violations: invalid.map(([propertyPath, message]) => ({ propertyPath, message })) }) }
    if (req.method === 'POST') { if (S.state) return no(422); S.state = { ...b, v: 1 }; return send(201, state()) }
    if (!S.state) return no(404)
    if (req.headers['if-match'] !== `"${S.state.v}"`) { S.log.push(`PATCH state 412 ${user}`); return send(412, state()) }
    Object.assign(S.state, b); S.state.v++; return send(200, state())
  }
  send(200, { member: [] })
}).listen(4950, '127.0.0.1')

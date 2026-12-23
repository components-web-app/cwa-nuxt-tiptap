// The e2e app's CWA API: the one fake core over HTTP, with a control port for the specs, rewording, delays, outages, a log and a stream of changes.
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createFakeCwaApi, UNIQUE_ENTITY } from '../../utils/fake-cwa-api'
import type { FakeCwaApi } from '../../utils/fake-cwa-api'

const P = '/_api'
const LIVE = `${P}/component/html_contents/1`

interface Reset { live?: { html?: string, v?: number }, drafts?: boolean }
interface Settings { delay: number | [number, number], down: boolean, refuse: number, reword: 'tidy' | 'drop' | 'none', users: Record<string, boolean>, invalidState?: boolean }

let core: FakeCwaApi
let S: Settings & { log: string[], sites: string[], published: number, before?: string }
const listeners = new Set<ServerResponse>()

const tidy = (html: string) => S.reword === 'tidy'
  ? html.replaceAll('<br>', '<br />').replaceAll('"', '&#34;').replace(/=&#34;(.*?)&#34;/g, '="$1"').replaceAll('&nbsp;', '\u00A0')
  : S.reword === 'drop' ? html.replaceAll('Q', '') : html

function reset(o: Reset = {}) {
  S = { delay: 0, down: false, refuse: 0, reword: 'tidy', users: { admin: true, other: true, third: true, visitor: false }, log: [], sites: [], published: 0 }
  core = createFakeCwaApi({ iri: LIVE, live: { html: o.live?.html ?? '<p>Start</p>', version: o.live?.v ?? 1 }, publishable: !!o.drafts, stores: html => html === null || html === undefined ? html : tidy(html) })
}
reset()

const current = () => core.handle('admin', LIVE) as Record<string, any>

function changed(who: string, by?: string) {
  const resource = by && { ...current(), _metadata: { ...current()._metadata, lastWrite: { userId: by, clientId: 'restore', at: new Date().toISOString() } } }
  listeners.forEach(listener => listener.write(`data: ${JSON.stringify({ who, ...(resource && { resource }) })}\n\n`))
}

function control(o: { reset?: Reset, set?: Partial<Settings>, outside?: string, by?: string, publish?: boolean | 'before' }) {
  o.reset && reset(o.reset)
  Object.assign(S, o.set)
  if ('outside' in o) {
    const at = core.api.draft ?? core.api.live
    Object.assign(at, { html: o.outside, version: at.version + 1 })
    changed('outside', o.by)
  }
  if (o.publish && core.api.draft) {
    o.publish === 'before' && (core.api.draft.html = S.before!)
    core.api.publish()
    S.published++
    changed('publish')
  }
  const { live, draft, state } = core.api
  return { published: S.published, live: { html: live.html, v: live.version }, draft: draft && { html: draft.html, v: draft.version }, state: state && { v: state.version, htmlHash: state.htmlHash }, log: S.log, sites: S.sites }
}

async function serve(req: IncomingMessage, res: ServerResponse) {
  let text = ''
  for await (const chunk of req) {
    text += chunk
  }
  const url = new URL(req.url!, 'http://x')
  const send = (code: number, body?: unknown) => {
    res.writeHead(code, { 'content-type': 'application/ld+json' })
    res.end(JSON.stringify(body ?? {}))
  }
  if (url.pathname === '/control') {
    return send(200, control(JSON.parse(text || '{}')))
  }
  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(':\n\n')
    listeners.add(res)
    req.on('close', () => listeners.delete(res))
    return
  }
  if (S.down) {
    return req.socket.destroy()
  }
  const method = req.method ?? 'GET'
  const path = url.pathname.replace(P, '')
  const user = /user=(\w+)/.exec(req.headers.cookie ?? '')?.[1]
  const [state, html] = [path.startsWith('/_/collaboration_states'), path.startsWith('/component/')]
  const write = method !== 'GET'
  ;(state || (write && html)) && S.sites.push(`${method} ${state ? 'state' : 'html'} ${req.headers['x-site'] ?? '-'}`)
  const delay = typeof S.delay === 'number' ? S.delay : S.delay[0] + Math.random() * (S.delay[1] - S.delay[0])
  delay && await new Promise(resolve => setTimeout(resolve, delay))
  const no = (code: number, line = `${method} ${path} ${code} ${user}`) => {
    S.log.push(line)
    return send(code)
  }
  if (path === '/me') {
    return user && S.users[user] ? send(200, { '@id': `${P}/users/${user}`, 'username': user, 'roles': ['ROLE_ADMIN'] }) : no(401)
  }
  if (!state && !html) {
    return send(200, { member: [] })
  }
  if ((write || state) && !user) {
    return no(401)
  }
  if ((write || state) && !S.users[user!]) {
    return no(403)
  }
  if (html && write && S.refuse > 0) {
    S.refuse--
    return no(500)
  }
  if (state && write && S.invalidState) {
    S.log.push(`${method} state 422 ${user}`)
    return send(422, { violations: [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] })
  }
  core.api.roles = Object.fromEntries(Object.entries(S.users).map(([name, admin]) => [name, admin ? 'admin' : 'user']))
  const before = (core.api.draft ?? core.api.live).html
  const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([name, value]): [string, string][] => typeof value === 'string' ? [[name, value]] : []))
  const body = text ? JSON.parse(text) : undefined
  try {
    const item = core.handle(user ?? '', `${url.pathname}${url.search}`, { method, headers, body })
    if (html && write) {
      body && 'html' in body && (S.before = before)
      S.log.push(`PATCH html 200 ${user} ${req.headers['x-cwa-client-id']?.slice(0, 4)}`)
      send(200, item)
      return changed('server')
    }
    send(method === 'POST' ? 201 : 200, item)
  }
  catch (error) {
    const { statusCode, data } = error as { statusCode?: number, data?: { violations?: { code?: string }[] } }
    if (!statusCode) {
      return send(501, { detail: (error as Error).message })
    }
    const duplicate = data?.violations?.some(({ code }) => code === UNIQUE_ENTITY)
    S.log.push(statusCode === 412 ? `PATCH ${state ? 'state' : 'html'} 412 ${user}` : statusCode === 422 && state && !duplicate ? `${method} state 422 ${user}` : `${method} ${path} ${statusCode} ${user}`)
    send(statusCode, data)
  }
}

http.createServer((req, res) => void serve(req, res)).listen(Number(process.env.PORT ?? 4950), '127.0.0.1')

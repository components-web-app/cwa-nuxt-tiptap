// The e2e app's CWA API: the one fake core over HTTP, or while the specs keep sites apart a fresh one for each site a request names, with a control port for the specs on the one core, rewording, delays, outages, a log and a stream of changes.
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createFakeCwaApi, UNIQUE_ENTITY } from '../../utils/fake-cwa-api'
import type { FakeCwaApi } from '../../utils/fake-cwa-api'

const P = '/_api'
const TEXTS = `${P}/component/html_contents/`
const LIVE = `${TEXTS}1`

interface Reset { live?: { html?: string, v?: number }, drafts?: boolean, texts?: Record<string, string> }
interface Fail { mode: 500 | 'hang' | 'down', until: number }
interface Settings { apart: boolean, delay: number | [number, number], down: boolean, refuse: number, reword: 'tidy' | 'drop' | 'none', users: Record<string, boolean>, invalidState?: boolean, setCookie?: string }

let core: FakeCwaApi
let made: Reset
let sites: Map<string, FakeCwaApi>
interface Write { at: number, method: string, iri: string, user?: string, html?: string, states: boolean }
let S: Settings & { log: string[], sites: string[], writes: Write[], published: number, before?: string, fail?: Fail, texts: string[] }
const listeners = new Set<ServerResponse>()

const tidy = (html: string) => S.reword === 'tidy'
  ? html.replaceAll('<br>', '<br />').replaceAll('"', '&#34;').replace(/=&#34;(.*?)&#34;/g, '="$1"').replaceAll('&nbsp;', '\u00A0')
  : S.reword === 'drop' ? html.replaceAll('Q', '') : html

function reset(o: Reset = {}) {
  S = { apart: false, delay: 0, down: false, refuse: 0, reword: 'tidy', users: { admin: true, other: true, third: true, visitor: false }, log: [], sites: [], writes: [], published: 0, texts: ['1', ...Object.keys(o.texts ?? {})] }
  made = o
  core = build(o)
  sites = new Map()
}

function build(o: Reset) {
  const api = createFakeCwaApi({ iri: LIVE, live: { html: o.live?.html ?? '<p>Start</p>', version: o.live?.v ?? 1 }, publishable: !!o.drafts, stores: html => html === null || html === undefined ? html : tidy(html) })
  Object.entries(o.texts ?? {}).forEach(([id, html]) => api.api.add(`${TEXTS}${id}`, html, { publishable: !!o.drafts }))
  return api
}
reset()

function storeOf(site: string | undefined) {
  if (!S.apart || !site) {
    return core
  }
  sites.has(site) || sites.set(site, build(made))
  return sites.get(site)!
}

const current = (text = '1') => core.handle('admin', `${TEXTS}${text}`) as Record<string, any>
const failing = () => !!S.fail && Date.now() < S.fail.until

function wrote(iri: string, username: string, store = core) {
  store.api.history[iri] = [{ user: { username }, agent: null }, ...store.api.history[iri] ?? []]
}

function changed(who: string, by?: string, text = '1') {
  const resource = by && { ...current(text), _metadata: { ...current(text)._metadata, lastWrite: { userId: by, clientId: 'restore', at: new Date().toISOString() } } }
  listeners.forEach(listener => listener.write(`data: ${JSON.stringify({ who, text, ...(resource && { resource }) })}\n\n`))
}

function shown(text: string) {
  const live = core.handle('visitor', `${TEXTS}${text}`) as Record<string, any>
  const seen = current(text)
  return { live: { html: live.html, v: live._metadata.version }, draft: seen['@id'] === live['@id'] ? undefined : { iri: seen['@id'], html: seen.html, v: seen._metadata.version } }
}

function control(o: { reset?: Reset, set?: Partial<Settings>, outside?: string, by?: string, publish?: boolean | 'before', deleteDraft?: boolean, text?: string, fail?: { mode: Fail['mode'], ms: number } }) {
  o.reset && reset(o.reset)
  Object.assign(S, o.set)
  o.fail && (S.fail = { mode: o.fail.mode, until: Date.now() + o.fail.ms })
  if ('outside' in o) {
    const at = core.api.draft ?? core.api.live
    Object.assign(at, { html: o.outside, version: at.version + 1 })
    o.by && wrote(LIVE, o.by.split('/').at(-1)!)
    changed('outside', o.by)
  }
  if (o.publish && core.api.draft) {
    o.publish === 'before' && (core.api.draft.html = S.before!)
    core.api.publish()
    S.published++
    changed('publish')
  }
  o.deleteDraft && core.api.discard() && changed('delete')
  const { live, draft, state } = core.api
  return { published: S.published, live: { html: live.html, v: live.version }, draft: draft && { iri: draft.iri, html: draft.html, v: draft.version }, texts: Object.fromEntries(S.texts.map(text => [text, shown(text)])), state: state && { v: state.version, htmlHash: state.htmlHash }, rows: [live, draft].flatMap(at => at ? [{ html: at.html, version: at.version, row: core.api.stateOf(at === live ? LIVE : draft!.iri) }] : []), writes: S.writes, failing: failing(), log: S.log, sites: S.sites }
}

async function serve(req: IncomingMessage, res: ServerResponse) {
  let text = ''
  for await (const chunk of req) {
    text += chunk
  }
  const url = new URL(req.url!, 'http://x')
  const send = (code: number, body?: unknown) => {
    res.writeHead(code, { 'content-type': 'application/ld+json', ...(S.setCookie && { 'set-cookie': `session=${S.setCookie}; Path=/; HttpOnly` }) })
    res.end(code === 204 ? undefined : JSON.stringify(body ?? {}))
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
  if (S.down || (failing() && S.fail!.mode === 'down')) {
    return req.socket.destroy()
  }
  if (failing() && S.fail!.mode === 'hang') {
    await new Promise(resolve => setTimeout(resolve, S.fail!.until - Date.now()))
    return req.socket.destroy()
  }
  if (failing()) {
    return send(S.fail!.mode as number)
  }
  const method = req.method ?? 'GET'
  const path = url.pathname.replace(P, '')
  const user = /user=(\w+)/.exec(req.headers.cookie ?? '')?.[1]
  const [state, html] = [path.startsWith('/_/collaboration_states'), path.startsWith('/component/')]
  const write = method !== 'GET'
  const site = req.headers['x-site'] as string | undefined
  ;(state || (write && html)) && S.sites.push(`${method} ${state ? 'state' : 'html'} ${site ?? '-'}`)
  const delay = typeof S.delay === 'number' ? S.delay : S.delay[0] + Math.random() * (S.delay[1] - S.delay[0])
  const since = S
  delay && await new Promise(resolve => setTimeout(resolve, delay))
  if (S !== since) {
    return req.socket.destroy()
  }
  const no = (code: number, line = `${method} ${path} ${code} ${user}`) => {
    S.log.push(line)
    return send(code)
  }
  if (path === '/logout') {
    S.log.push(`LOGOUT ${user}`)
    S.writes.push({ at: Date.now(), method: 'LOGOUT', iri: path, user, states: false })
    return send(200, {})
  }
  if (path === '/me') {
    return user && S.users[user] ? send(200, { '@id': `${P}/users/${user}`, 'username': user, 'roles': ['ROLE_ADMIN'] }) : no(401)
  }
  if (path.startsWith('/_/change_history_entries')) {
    return send(200, storeOf(site).handle(user ?? '', `${url.pathname}${url.search}`))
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
  if (write && S.invalidState && (state || (html && !!text && 'collaborationStates' in (JSON.parse(text) ?? {})))) {
    S.log.push(`${method} state 422 ${user}`)
    return send(422, { violations: [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] })
  }
  const store = storeOf(site)
  store.api.roles = Object.fromEntries(Object.entries(S.users).map(([name, admin]) => [name, admin ? 'admin' : 'user']))
  const before = (store.api.draft ?? store.api.live).html
  const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([name, value]): [string, string][] => typeof value === 'string' ? [[name, value]] : []))
  const body = text ? JSON.parse(text) : undefined
  try {
    const item = store.handle(user ?? '', `${url.pathname}${url.search}`, { method, headers, body })
    const text = /^\/component\/html_contents\/(\d+)/.exec(path)?.[1] ?? '1'
    html && write && S.writes.push({ at: Date.now(), method: body?.publishedAt ? 'PUBLISH' : method, iri: `${P}${path}`, user, html: body?.html, states: !!body?.collaborationStates })
    html && write && user && wrote(`${TEXTS}${text}`, user, store)
    if (html && method === 'DELETE') {
      S.log.push(`DELETE html 204 ${user}`)
      send(204)
      return changed('delete', undefined, text)
    }
    if (html && write && body?.publishedAt) {
      S.log.push(`PUBLISH html 200 ${user}`)
      S.published++
      send(200, item)
      return changed('publish', undefined, text)
    }
    if (html && write) {
      body && 'html' in body && (S.before = before)
      S.log.push(`PATCH html 200 ${user} ${req.headers['x-cwa-client-id']?.slice(0, 4)}`)
      send(200, item)
      return changed('server', undefined, text)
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

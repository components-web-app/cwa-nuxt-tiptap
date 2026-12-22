import { appendFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createSharedField } from './shared-field'
import type { FieldApi } from './shared-field'
import { createTexts } from './text'
import { FIELD } from './y-document'
import { invalidState } from '../../../test/utils/collaboration-state'

const LIVE = '/_api/component/html_contents/0a4b7c1e-live'
const texts = createTexts([])

type Kind = 'type' | 'save' | 'refresh' | 'deliver' | 'apply' | 'answer' | 'publish' | 'edit' | 'remove' | 'restore' | 'reload'
interface Op { kind: Kind, at: number, pick: number }
const WEIGHTS: [Kind, number][] = [['type', 14], ['save', 6], ['refresh', 2], ['deliver', 12], ['apply', 12], ['answer', 12], ['publish', 1], ['edit', 1], ['remove', 1], ['restore', 1], ['reload', 1]]

function random(seed: number) {
  let value = seed >>> 0 || 1
  return () => {
    value ^= value << 13
    value ^= value >>> 17
    value ^= value << 5
    return (value >>> 0) / 2 ** 32
  }
}

export function opsFor(seed: number, length = 70): { servers: number, ops: Op[] } {
  const next = random(seed)
  const total = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0)
  const ops = Array.from({ length }, () => {
    let roll = next() * total
    const [kind] = WEIGHTS.find(([, weight]) => (roll -= weight) < 0)!
    return { kind, at: Math.floor(next() * 3), pick: Math.floor(next() * 1000) }
  })
  return { servers: 2 + Math.floor(next() * 2), ops }
}

const words = (html: string | null | undefined) => (html ?? '').match(/\b[tox]\d+\b/g) ?? []
const tick = () => new Promise(resolve => setImmediate(resolve))

interface Call { label: string, run: () => unknown, outcome?: { value?: unknown, error?: unknown }, resolve: (value: unknown) => void, reject: (error: unknown) => void }

function world() {
  let drafts = 0
  const api = {
    live: { html: '<p>Start</p>', version: 1 },
    draft: undefined as undefined | { iri: string, html: string, version: number },
    gone: new Set<string>(),
    state: undefined as undefined | { state: string, htmlHash: string, version: number },
    history: ['<p>Start</p>'] as string[],
  }
  const calls: Call[] = []
  const refused = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status }, data })
  const itemNow = () => api.draft ? { '@id': api.draft.iri, 'html': api.draft.html, 'publishedResource': LIVE, '_metadata': { version: api.draft.version } } : { '@id': LIVE, 'html': api.live.html, '_metadata': { version: api.live.version } }
  const stateItem = () => api.state && { '@id': '/_api/_/collaboration_states/1', 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
  const current = () => api.draft ?? api.live
  function written(html: string) {
    api.history.push(html)
  }
  function writeHtml(iri: string, version: number | undefined, html: string) {
    if (api.gone.has(iri)) {
      throw refused(404)
    }
    if (iri === LIVE && !api.draft) {
      if (version !== api.live.version) {
        throw refused(412)
      }
      api.draft = { iri: `/_api/component/html_contents/d${++drafts}`, html, version: 1 }
      written(html)
      return itemNow()
    }
    const at = current()
    if (version !== at.version) {
      throw refused(412)
    }
    Object.assign(at, { html, version: at.version + 1 })
    written(html)
    return itemNow()
  }
  const queued = <T>(label: string, run: () => T) => new Promise<T>((resolve, reject) => {
    calls.push({ label, run, resolve: resolve as (value: unknown) => void, reject })
  })
  const fields: FieldApi = {
    resource: () => queued('get', () => structuredClone(itemNow())),
    state: () => queued('get state', () => structuredClone(stateItem())),
    write: (_cookie, iri, version, body) => queued(`write ${iri}`, () => {
      if (iri.includes('collaboration_states')) {
        const invalid = invalidState(body)
        if (invalid) {
          throw invalid
        }
        if (version !== api.state!.version) {
          throw refused(412, stateItem())
        }
        api.state = { ...(body as { state: string, htmlHash: string }), version: api.state!.version + 1 }
        return stateItem()!
      }
      return writeHtml(iri, version, body.html as string)
    }),
    createState: (_cookie, _iri, field, body) => queued('create state', () => {
      const invalid = invalidState(body, field)
      if (invalid) {
        throw invalid
      }
      if (api.state) {
        throw Object.assign(refused(422), { data: { violations: [{ propertyPath: 'component', message: 'exists' }] } })
      }
      api.state = { ...(body as { state: string, htmlHash: string }), version: 1 }
      return stateItem()!
    }),
  }

  const allowedGone = new Set<string>()
  const outsideWords = new Set<string>()
  const typed: string[] = []
  const trace: string[] = []
  const deliveries: { to: Server, update: Uint8Array }[] = []
  interface Server { doc: Y.Doc, field: ReturnType<typeof createSharedField>, chain: Promise<unknown>, busy: number, failures: string[] }
  const servers: Server[] = []

  function link(server: Server) {
    server.doc.on('update', (update: Uint8Array, origin: unknown) => {
      origin !== 'redis' && servers.filter(other => other !== server).forEach(other => deliveries.push({ to: other, update }))
    })
  }

  function queue(server: Server, label: string, work: () => Promise<unknown>) {
    server.busy++
    server.chain = server.chain.then(work).catch(error => server.failures.push(`${label}: ${(error as Error).message}`)).finally(() => server.busy--)
  }

  function start(index: number) {
    const doc = new Y.Doc()
    const server: Server = { doc, field: createSharedField(doc, LIVE, 'html', fields, texts, 'server'), chain: Promise.resolve(), busy: 0, failures: [] }
    servers[index] = server
    link(server)
    servers.filter(other => other !== server).forEach(other => deliveries.push({ to: server, update: Y.encodeStateAsUpdate(other.doc) }))
    queue(server, 'load', () => server.field.load('cookie'))
  }

  function outside(html: string) {
    const before = current().html
    words(before).filter(word => !words(html).includes(word)).forEach(word => allowedGone.add(word))
    const at = current()
    Object.assign(at, { html, version: at.version + 1 })
    written(html)
  }

  let counter = 0
  async function run({ kind, at, pick }: Op) {
    const server = servers[at % servers.length]!
    const unapplied = calls.filter(call => !call.outcome)
    const applied = calls.filter(call => call.outcome)
    switch (kind) {
      case 'type': {
        const fragment = server.doc.getXmlFragment(FIELD)
        if (!fragment.length) {
          return false
        }
        const paragraph = fragment.get(pick % fragment.length) as Y.XmlElement
        const text = paragraph.get(0) as Y.XmlText | undefined
        if (!(text instanceof Y.XmlText)) {
          return false
        }
        const word = `t${++counter}`
        typed.push(word)
        pick % 2 ? text.insert(text.length, ` ${word}`) : text.insert(0, `${word} `)
        trace.push(`server ${at % servers.length} types ${word}`)
        return true
      }
      case 'save':
      case 'refresh':
        queue(server, kind, () => kind === 'save' ? server.field.save('cookie') : server.field.refresh('cookie'))
        trace.push(`server ${at % servers.length} ${kind}s`)
        return true
      case 'deliver': {
        if (!deliveries.length) {
          return false
        }
        const [{ to, update }] = deliveries.splice(pick % deliveries.length, 1)
        servers.includes(to) && Y.applyUpdate(to.doc, update, 'redis')
        trace.push(`redis delivers to server ${servers.indexOf(to)}`)
        return true
      }
      case 'apply': {
        const call = unapplied[pick % (unapplied.length || 1)]
        if (!call) {
          return false
        }
        try {
          call.outcome = { value: call.run() }
        }
        catch (error) {
          call.outcome = { error }
        }
        trace.push(`api handles ${call.label}${call.outcome.error ? ` → ${(call.outcome.error as Error).message}` : ''}`)
        return true
      }
      case 'answer': {
        const call = applied[pick % (applied.length || 1)]
        if (!call) {
          return false
        }
        calls.splice(calls.indexOf(call), 1)
        call.outcome!.error ? call.reject(call.outcome!.error) : call.resolve(call.outcome!.value)
        trace.push(`api answers ${call.label}`)
        return true
      }
      case 'publish':
        if (!api.draft) {
          return false
        }
        api.live = { html: api.draft.html, version: api.live.version + 1 }
        api.gone.add(api.draft.iri)
        api.draft = undefined
        trace.push('outside: publish')
        return true
      case 'edit': {
        const word = `o${++counter}`
        outsideWords.add(word)
        outside(current().html.replace(/<\/p>$/, ` ${word}</p>`))
        trace.push(`outside: edit adds ${word}`)
        return true
      }
      case 'remove': {
        const there = words(current().html)
        if (!there.length) {
          return false
        }
        const word = there[pick % there.length]!
        outside(current().html.replace(new RegExp(` ?\\b${word}\\b ?`), ' ').replace(/<p> /g, '<p>').replace(/ <\/p>/g, '</p>'))
        trace.push(`outside: edit removes ${word}`)
        return true
      }
      case 'restore': {
        const html = api.history[pick % api.history.length]!
        outside(html)
        trace.push(`outside: restore ${html}`)
        return true
      }
      case 'reload':
        if (server.busy) {
          return false
        }
        server.doc.destroy()
        start(at % servers.length)
        trace.push(`server ${at % servers.length} unloads and loads again`)
        return true
    }
  }

  async function settle() {
    for (let rounds = 0; rounds < 400; rounds++) {
      await tick()
      if (calls.length) {
        const call = calls[0]!
        call.outcome ??= (() => {
          try {
            return { value: call.run() }
          }
          catch (error) {
            return { error }
          }
        })()
        calls.shift()
        call.outcome.error ? call.reject(call.outcome.error) : call.resolve(call.outcome.value)
        continue
      }
      if (deliveries.length) {
        const { to, update } = deliveries.shift()!
        servers.includes(to) && Y.applyUpdate(to.doc, update, 'redis')
        continue
      }
      if (servers.every(server => !server.busy)) {
        return
      }
    }
    throw new Error('never settled')
  }

  async function quiesce() {
    await settle()
    trace.push(`  settled: ${look()}`)
    for (let round = 0; round < 4; round++) {
      for (const server of servers) {
        queue(server, 'refresh', () => server.field.refresh('cookie'))
        await settle()
        trace.push(`  settled refresh of server ${servers.indexOf(server)}: ${look()}`)
        queue(server, 'save', () => server.field.save('cookie'))
        await settle()
        trace.push(`  settled save of server ${servers.indexOf(server)}: ${look()}`)
      }
    }
  }

  function problems() {
    const htmls = servers.map(server => texts.toHtml(server.doc))
    const stored = current().html
    const found: string[] = []
    htmls.some(html => html !== htmls[0]) && found.push(`servers differ: ${JSON.stringify(htmls)}`)
    servers.some(server => !texts.shows(server.doc, stored)) && found.push(`stored differs: ${stored} vs ${htmls[0]}`)
    for (const [where, html] of [...htmls.map((html, index) => [`server ${index}`, html] as const), ['stored', stored] as const]) {
      const seen = words(html)
      const lost = [...typed, ...outsideWords].filter(word => !allowedGone.has(word) && !seen.includes(word))
      const twice = [...new Set(seen)].filter(word => seen.filter(other => other === word).length > 1)
      lost.length && found.push(`${where} lost ${lost.join(' ')}`)
      twice.length && found.push(`${where} repeats ${twice.join(' ')}`)
    }
    return found
  }

  const look = () => `${servers.map(server => texts.toHtml(server.doc)).join(' | ')} || ${api.draft ? `draft ${api.draft.iri} v${api.draft.version}` : `live v${api.live.version}`} ${current().html} || state v${api.state?.version} ${api.state?.htmlHash}`
  return { start, run, quiesce, problems, trace, servers, look }
}

export async function play(servers: number, ops: Op[], verbose = false) {
  const model = world()
  for (let index = 0; index < servers; index++) {
    model.start(index)
  }
  const done: Op[] = []
  for (const op of ops) {
    if (await model.run(op)) {
      done.push(op)
    }
    await tick()
    verbose && model.trace.push(`    ${model.look()}`)
  }
  let found: string[]
  try {
    await model.quiesce()
    found = model.problems()
  }
  catch (error) {
    found = [(error as Error).message]
  }
  return { found, trace: model.trace, done, failures: model.servers.flatMap(server => server.failures) }
}

export async function shrink(servers: number, ops: Op[]) {
  let kept = ops
  for (let index = kept.length - 1; index >= 0; index--) {
    const fewer = [...kept.slice(0, index), ...kept.slice(index + 1)]
    if ((await play(servers, fewer)).found.length) {
      kept = fewer
    }
  }
  return kept
}

const CI_SEEDS = Array.from({ length: 150 }, (_, index) => index + 1)

describe('a field\'s shared text on two or three servers, under random typing, saves, refusals, Redis delays and writes from outside', () => {
  test.each(CI_SEEDS)('keeps every word typed once in every server and the stored HTML, except words an outside write removed (seed %i)', async (seed) => {
    const { servers, ops } = opsFor(seed)
    const { found } = await play(servers, ops)
    if (found.length) {
      const minimal = await shrink(servers, ops)
      const replay = await play(servers, minimal)
      expect({ seed, found, trace: replay.trace }).toEqual({ seed, found: [], trace: [] })
    }
    expect(found).toEqual([])
  })
})

describe.runIf(process.env.MODEL_SEEDS || process.env.MODEL_SHRINK)('exploring seeds', () => {
  const print = (...parts: unknown[]) => appendFileSync(process.env.MODEL_OUT ?? 'model-out.txt', `${parts.join(' ')}\n`)
  test('prints each failing seed, or the minimal trace of one', async () => {
    if (process.env.MODEL_SHRINK) {
      const seed = Number(process.env.MODEL_SHRINK)
      const { servers, ops } = opsFor(seed)
      const minimal = await shrink(servers, ops)
      const replay = await play(servers, minimal, true)
      print(JSON.stringify({ seed, servers, found: replay.found, failures: replay.failures, trace: replay.trace }, null, 1))
      return
    }
    const [from, to] = process.env.MODEL_SEEDS!.split('-').map(Number)
    const failing: number[] = []
    for (let seed = from!; seed <= to!; seed++) {
      const { servers, ops } = opsFor(seed)
      const { found } = await play(servers, ops)
      if (found.length) {
        failing.push(seed)
        print('SEED', seed, JSON.stringify(found).slice(0, 300))
      }
    }
    print('FAILING', failing.length, 'of', to! - from! + 1, JSON.stringify(failing))
  }, 3_600_000)
})

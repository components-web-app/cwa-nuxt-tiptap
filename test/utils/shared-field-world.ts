// Several servers holding one field's shared text over a fake API with the real one's rules, step by step.
import * as Y from 'yjs'
import { createSharedField } from '../../src/runtime/server/shared-field'
import type { FieldApi } from '../../src/runtime/server/shared-field'
import { createTexts } from '../../src/runtime/server/text'
import { FIELD } from '../../src/runtime/server/y-document'
import { invalidState } from './collaboration-state'

export const LIVE = '/_api/component/html_contents/0a4b7c1e-live'
export const texts = createTexts([])

export type Kind = 'type' | 'paragraph' | 'save' | 'refresh' | 'deliver' | 'apply' | 'answer' | 'publish' | 'edit' | 'remove' | 'cut' | 'restore' | 'reload'
export interface Op { kind: Kind, at: number, pick: number }

export const words = (html: string | null | undefined): string[] => (html ?? '').match(/\b[tox]\d+\b/g) ?? []
export const tick = () => new Promise(resolve => setImmediate(resolve))

interface Call { from: number, label: string, run: () => unknown, outcome?: { value?: unknown, error?: unknown }, resolve: (value: unknown) => void, reject: (error: unknown) => void }
interface Server { doc: Y.Doc, field: ReturnType<typeof createSharedField>, chain: Promise<unknown>, busy: number, failures: string[], outside: number }
interface Version { html: string, version: number }

export interface Start { live?: Version, draft?: Version & { iri: string }, state?: { html: string, htmlHash: string, version: number } }

export function createWorld(start: Start = {}) {
  let drafts = 0
  const api = {
    live: start.live ?? { html: '<p>Start</p>', version: 1 },
    draft: start.draft as undefined | { iri: string, html: string, version: number },
    gone: new Set<string>(),
    state: start.state && { state: Buffer.from(texts.seed(start.state.html)).toString('base64'), htmlHash: start.state.htmlHash, version: start.state.version },
    history: [] as string[],
  }
  api.history.push(api.draft?.html ?? api.live.html)
  const calls: Call[] = []
  const refused = (status: number, data?: unknown) => Object.assign(new Error(String(status)), { response: { status }, data })
  const itemNow = () => api.draft ? { '@id': api.draft.iri, 'html': api.draft.html, 'publishedResource': LIVE, '_metadata': { version: api.draft.version } } : { '@id': LIVE, 'html': api.live.html, '_metadata': { version: api.live.version } }
  const stateItem = () => api.state && { '@id': '/_api/_/collaboration_states/1', 'state': api.state.state, 'htmlHash': api.state.htmlHash, '_metadata': { version: api.state.version } }
  const current = () => api.draft ?? api.live

  function writeHtml(iri: string, version: number | undefined, html: string) {
    if (api.gone.has(iri)) {
      throw refused(404)
    }
    if (iri === LIVE && !api.draft) {
      if (version !== api.live.version) {
        throw refused(412)
      }
      api.draft = { iri: `/_api/component/html_contents/d${++drafts}`, html, version: 1 }
      api.history.push(html)
      return itemNow()
    }
    const at = current()
    if (version !== at.version) {
      throw refused(412)
    }
    Object.assign(at, { html, version: at.version + 1 })
    api.history.push(html)
    return itemNow()
  }

  function apiFor(from: number): FieldApi {
    const queued = <T>(label: string, run: () => T) => new Promise<T>((resolve, reject) => {
      calls.push({ from, label, run, resolve: resolve as (value: unknown) => void, reject })
    })
    return {
      resource: () => queued('get', () => structuredClone(itemNow())),
      state: () => queued('get state', () => structuredClone(stateItem())),
      write: (_cookie, iri, version, body) => queued(iri.includes('collaboration_states') ? 'write state' : `write ${iri.replace(/.*\//, '')}`, () => {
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
  }

  const allowedGone = new Set<string>()
  const outsideWords = new Set<string>()
  const typed: string[] = []
  const trace: string[] = []
  let deliveries: { to: Server, update: Uint8Array }[] = []
  const servers: Server[] = []
  let counter = 0

  function queue(server: Server, label: string, work: () => Promise<unknown>) {
    server.busy++
    server.chain = server.chain.then(work).catch(error => server.failures.push(`${label}: ${(error as Error).message}`)).finally(() => server.busy--)
  }

  function startServer(index: number) {
    const doc = new Y.Doc()
    const server: Server = { doc, field: undefined as never, chain: Promise.resolve(), busy: 0, failures: [], outside: 0 }
    server.field = createSharedField(doc, LIVE, 'html', apiFor(index), texts, 'server', { outside: () => server.outside++ })
    servers[index] = server
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      origin !== 'redis' && servers.filter(other => other !== server).forEach(other => deliveries.push({ to: other, update }))
    })
    servers.filter(other => other !== server).forEach(other => deliveries.push({ to: server, update: Y.encodeStateAsUpdate(other.doc) }))
    queue(server, 'load', () => server.field.load('cookie'))
    trace.push(`server ${index} loads`)
  }

  function outside(html: string, label: string) {
    words(current().html).filter(word => !words(html).includes(word)).forEach(word => allowedGone.add(word))
    const at = current()
    Object.assign(at, { html, version: at.version + 1 })
    api.history.push(html)
    trace.push(`outside: ${label}`)
  }

  function paragraphs(server: Server) {
    return server.doc.getXmlFragment(FIELD).toArray().filter((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.get(0) instanceof Y.XmlText)
  }

  const world = {
    verbose: false,
    api,
    servers,
    trace,
    start: startServer,
    type(at: number, where: 'start' | 'end' = 'end', paragraph = -1) {
      const all = paragraphs(servers[at]!)
      const text = all.at(paragraph % (all.length || 1))?.get(0) as Y.XmlText | undefined
      if (!text) {
        return undefined
      }
      const word = `t${++counter}`
      typed.push(word)
      where === 'end' ? text.insert(text.length, ` ${word}`) : text.insert(0, `${word} `)
      trace.push(`server ${at} types ${word}`)
      return word
    },
    newParagraph(at: number) {
      const word = `t${++counter}`
      typed.push(word)
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText(word)])
      const fragment = servers[at]!.doc.getXmlFragment(FIELD)
      fragment.insert(fragment.length, [paragraph])
      trace.push(`server ${at} types ${word} in a new paragraph`)
      return word
    },
    save(at: number) {
      queue(servers[at]!, 'save', () => servers[at]!.field.save('cookie'))
      trace.push(`server ${at} saves`)
    },
    refresh(at: number) {
      queue(servers[at]!, 'refresh', () => servers[at]!.field.refresh('cookie'))
      trace.push(`server ${at} refreshes`)
    },
    pending: (from?: number) => calls.filter(call => from === undefined || call.from === from),
    applyCall(call: Call) {
      try {
        call.outcome = { value: call.run() }
      }
      catch (error) {
        call.outcome = { error }
      }
      trace.push(`api handles ${call.label} for server ${call.from}${call.outcome.error ? ` → ${(call.outcome.error as Error).message}` : ''}${world.verbose ? `\n      ${world.look()}` : ''}`)
    },
    answerCall(call: Call) {
      calls.splice(calls.indexOf(call), 1)
      call.outcome!.error ? call.reject(call.outcome!.error) : call.resolve(call.outcome!.value)
    },
    async handle(from: number, label?: string) {
      await tick()
      const call = calls.find(call => call.from === from && !call.outcome && (!label || call.label.startsWith(label)))
      if (!call) {
        throw new Error(`server ${from} sent no ${label ?? 'call'}: ${calls.filter(call => call.from === from).map(call => call.label).join(', ')}`)
      }
      world.applyCall(call)
      world.answerCall(call)
      await tick()
      return call.outcome
    },
    async drain(from: number) {
      for (let rounds = 0; rounds < 200; rounds++) {
        await tick()
        const call = calls.find(call => call.from === from)
        if (!call) {
          if (!servers[from]!.busy) {
            return
          }
          continue
        }
        call.outcome ?? world.applyCall(call)
        world.answerCall(call)
      }
      throw new Error(`server ${from} never settled`)
    },
    deliver(to?: number) {
      const due = deliveries.filter(delivery => to === undefined || delivery.to === servers[to])
      deliveries = deliveries.filter(delivery => !due.includes(delivery))
      due.forEach(({ to: server, update }) => servers.includes(server) && Y.applyUpdate(server.doc, update, 'redis'))
      trace.push(`redis delivers${to === undefined ? '' : ` to server ${to}`}`)
    },
    dropRedis() {
      deliveries = []
      trace.push('redis restarts and drops what it had')
    },
    publish() {
      if (!api.draft) {
        return false
      }
      api.live = { html: api.draft.html, version: api.live.version + 1 }
      api.gone.add(api.draft.iri)
      api.draft = undefined
      trace.push('outside: publish')
      return true
    },
    outsideAdds() {
      const word = `o${++counter}`
      outsideWords.add(word)
      outside(current().html.replace(/<\/p>$/, ` ${word}</p>`), `edit adds ${word}`)
      return word
    },
    outsideRemoves(pick: number) {
      const there = words(current().html)
      if (!there.length) {
        return false
      }
      const word = there[pick % there.length]!
      outside(current().html.replace(new RegExp(` ?\\b${word}\\b ?`), ' ').replace(/<p> /g, '<p>').replace(/ <\/p>/g, '</p>').replace(/<p><\/p>/g, '<p></p>'), `edit removes ${word}`)
      return true
    },
    outsideCuts(pick: number) {
      const all = current().html.match(/<p>.*?<\/p>/g) ?? []
      if (all.length < 2) {
        return false
      }
      const cut = all[pick % all.length]!
      outside(all.filter(paragraph => paragraph !== cut).join(''), `edit removes the paragraph ${cut}`)
      return true
    },
    restore(pick: number) {
      outside(api.history[pick % api.history.length]!, 'restore')
    },
    reload(at: number) {
      if (servers[at]!.busy) {
        return false
      }
      servers[at]!.doc.destroy()
      startServer(at)
      trace.push(`server ${at} unloads and loads again`)
      return true
    },
    async run({ kind, at, pick }: Op) {
      const index = at % servers.length
      const unapplied = calls.filter(call => !call.outcome)
      const applied = calls.filter(call => call.outcome)
      switch (kind) {
        case 'type':
          return !!world.type(index, pick % 2 ? 'end' : 'start', pick)
        case 'paragraph':
          return !!paragraphs(servers[index]!).length && !!world.newParagraph(index)
        case 'save':
          world.save(index)
          return true
        case 'refresh':
          world.refresh(index)
          return true
        case 'deliver': {
          if (!deliveries.length) {
            return false
          }
          const { to, update } = deliveries.splice(pick % deliveries.length, 1)[0]!
          servers.includes(to) && Y.applyUpdate(to.doc, update, 'redis')
          trace.push(`redis delivers to server ${servers.indexOf(to)}`)
          return true
        }
        case 'apply':
          return !!unapplied.length && (world.applyCall(unapplied[pick % unapplied.length]!), true)
        case 'answer': {
          const call = applied[pick % (applied.length || 1)]
          if (!call) {
            return false
          }
          world.answerCall(call)
          trace.push(`api answers ${call.label} for server ${call.from}`)
          return true
        }
        case 'publish':
          return world.publish()
        case 'edit':
          world.outsideAdds()
          return true
        case 'remove':
          return world.outsideRemoves(pick)
        case 'cut':
          return world.outsideCuts(pick)
        case 'restore':
          world.restore(pick)
          return true
        case 'reload':
          return world.reload(index)
      }
    },
    look: () => `${servers.map(server => texts.toHtml(server.doc)).join(' | ')} || ${api.draft ? `draft ${api.draft.iri.replace(/.*\//, '')} v${api.draft.version}` : `live v${api.live.version}`} ${current().html} || state v${api.state?.version}`,
    async settle() {
      for (let rounds = 0; rounds < 600; rounds++) {
        await tick()
        if (calls.length) {
          const call = calls[0]!
          call.outcome ?? world.applyCall(call)
          world.answerCall(call)
          continue
        }
        if (deliveries.length) {
          world.deliver()
          continue
        }
        if (servers.every(server => !server.busy)) {
          return
        }
      }
      throw new Error('never settled')
    },
    async quiesce() {
      await world.settle()
      for (let round = 0; round < 4; round++) {
        for (const [index, server] of servers.entries()) {
          queue(server, 'refresh', () => server.field.refresh('cookie'))
          await world.settle()
          queue(server, 'save', () => server.field.save('cookie'))
          await world.settle()
          trace.push(`  settled save of server ${index}: ${world.look()}`)
        }
      }
    },
    problems() {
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
      found.push(...servers.flatMap(server => server.failures.filter(failure => !failure.includes('Others kept saving first'))))
      return found
    },
  }
  return world
}

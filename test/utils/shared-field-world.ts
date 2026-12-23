// Several servers holding one field's shared text over a fake API with the real one's rules, step by step.
import * as Y from 'yjs'
import { Transform } from '@tiptap/pm/transform'
import type { Node } from '@tiptap/pm/model'
import { updateYFragment } from '@tiptap/y-tiptap'
import { createSharedField } from '../../src/runtime/server/text/shared-field'
import type { FieldApi } from '../../src/runtime/server/text/shared-field'
import { createTexts } from '../../src/runtime/server/text/text'
import { FIELD } from '../../src/runtime/server/text/y-document'
import { createRecords, outsideOf } from '../../src/runtime/server/text/records'
import type { Replaced } from '../../src/runtime/server/text/records'
import { invalidState } from './collaboration-state'

export const LIVE = '/_api/component/html_contents/0a4b7c1e-live'
export const texts = createTexts([])

export type Kind = 'type' | 'paragraph' | 'erase' | 'retype' | 'mark' | 'save' | 'refresh' | 'deliver' | 'apply' | 'answer' | 'publish' | 'deleteDraft' | 'edit' | 'remove' | 'cut' | 'bold' | 'restore' | 'reload' | 'cold' | 'keep'
export const NESTED = '<h2>Start</h2><p>Start</p><ul><li><p>Start</p></li><li><p>Start</p></li></ul><blockquote><p>Start</p><p>Start</p></blockquote>'
export interface Op { kind: Kind, at: number, pick: number }

export const words = (html: string | null | undefined): string[] => (html ?? '').match(/\b[tox]\d+\b/g) ?? []
const leftovers = (html: string | null) => (html ?? '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(token => token && !/^(Start|[tox]\d+)$/.test(token)).join('')
const within = (word: string, letters: string) => [...word].every(letter => letters.includes(letter) && ((letters = letters.replace(letter, '')), true))
export const tick = () => new Promise(resolve => setImmediate(resolve))

function textblocks(node: Node) {
  const found: { node: Node, pos: number }[] = []
  node.descendants((child, pos) => {
    child.isTextblock && found.push({ node: child, pos })
    return !child.isTextblock
  })
  return found
}

function wordsIn(node: Node) {
  return textblocks(node).flatMap(({ node: block, pos }) => [...block.textContent.matchAll(/\b[tox]\d+\b/g)].map(match => ({ word: match[0], from: pos + 1 + match.index, to: pos + 1 + match.index + match[0].length, block })))
}

function withoutBlock(tr: Transform, pos: number) {
  const $pos = tr.doc.resolve(pos)
  let [from, size] = [pos, tr.doc.nodeAt(pos)!.nodeSize]
  for (let depth = $pos.depth; depth > 0; depth--) {
    const parent = $pos.node(depth)
    if (parent.childCount > 1 && !(parent.type.name === 'listItem' && $pos.index(depth) === 0)) {
      break
    }
    [from, size] = [$pos.before(depth), parent.nodeSize]
  }
  if (tr.doc.resolve(from).depth === 0 && tr.doc.childCount === 1) {
    return false
  }
  tr.delete(from, from + size)
  return true
}

interface Call { from: number, label: string, run: () => unknown, outcome?: { value?: unknown, error?: unknown }, resolve: (value: unknown) => void, reject: (error: unknown) => void }
interface Server { doc: Y.Doc, records: Y.Doc, field: ReturnType<typeof createSharedField>, chain: Promise<unknown>, busy: number, failures: string[], outside: number, words: string[] }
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
      resource: (_cookie, iri) => queued('get', () => {
        if (api.gone.has(iri)) {
          throw refused(404)
        }
        return structuredClone(itemNow())
      }),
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

  const outsideWords = new Set<string>()
  const typed: string[] = []
  const trace: string[] = []
  const removed = new Set<string>()
  const replacedWords = new Set<string>()
  const fromOutside = new Set<string>()
  const excused = new Set<string>()
  const unheard = new Set<string>()
  const onlyInFlight = new Set<string>()
  const retypes: { client: number, clock: number }[] = []
  const missesRetype = (doc: Y.Doc) => retypes.some(({ client, clock }) => client !== doc.clientID && (Y.decodeStateVector(Y.encodeStateVector(doc)).get(client) ?? 0) < clock)
  const noteExcused = (doc: Y.Doc) => {
    const html = texts.toHtml(doc)
    const seen = words(html)
    for (const word of typed.filter(word => !seen.includes(word) && !removed.has(word) && !excused.has(word) && !unheard.has(word) && within(word, leftovers(html)))) {
      excused.add(word)
      trace.push(`${word} is garbled: a text diff handed letters between it and a word erased beside it at the same time`)
    }
  }
  let deliveries: { from?: Server, to: Server, update: Uint8Array, replacing?: boolean }[] = []
  const servers: Server[] = []
  let counter = 0

  function queue(server: Server, label: string, work: () => Promise<unknown>) {
    server.busy++
    server.chain = server.chain.then(work).catch(error => server.failures.push(`${label}: ${(error as Error).message}`)).finally(() => server.busy--)
  }

  function startServer(index: number) {
    const doc = new Y.Doc()
    doc.on('afterTransaction', (transaction: Y.Transaction) => transaction.origin === 'redis' && noteExcused(doc))
    const server: Server = { doc, records: createRecords(), field: undefined as never, chain: Promise.resolve(), busy: 0, failures: [], outside: 0, words: [] }
    const outsideTaken = (html: string | null | undefined) => {
      server.outside++
      for (const word of [...onlyInFlight].filter(word => !servers.some(other => other.words.includes(word)))) {
        excused.add(word)
        trace.push(`${word} may be lost: its server restarted before any other held it, so it was still crossing Redis when a change from outside was applied`)
      }
      servers.filter(other => other !== server).flatMap(other => other.words).filter(word => !server.words.includes(word) && !replacedWords.has(word)).forEach(word => unheard.add(word))
      fromOutside.has(texts.hash(html)) || server.failures.push(`took ${html}, which nothing outside stored, for a change from outside`)
      words(html).forEach(word => removed.delete(word))
    }
    const windows = () => servers.map(other => other.doc.clientID)
    const catchUp = async () => {
      servers.filter(other => other !== server).forEach(other => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(doc)), 'redis'))
      trace.push(`server ${index} takes in what the others hold`)
      return servers.filter(other => other !== server).map(other => other.doc.clientID)
    }
    server.field = createSharedField(doc, LIVE, 'html', apiFor(index), texts, 'server', { outside: outsideTaken, windows, catchUp, records: server.records })
    servers[index] = server
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const [before, after] = [server.words, words(texts.toHtml(doc))]
      server.words = after
      after.forEach(word => onlyInFlight.delete(word))
      ;(origin === 'server' || origin === 'redis replacing') && before.filter(word => !after.includes(word)).forEach(word => replacedWords.add(word))
      const replacing = origin === 'server' && before.join() !== after.join()
      !String(origin).startsWith('redis') && servers.filter(other => other !== server).forEach(other => deliveries.push({ from: server, to: other, update, replacing }))
    })
    servers.filter(other => other !== server).forEach(other => deliveries.push({ to: server, update: Y.encodeStateAsUpdate(other.doc) }))
    queue(server, 'load', () => server.field.load('cookie'))
    trace.push(`server ${index} loads`)
  }

  function outside(html: string, label: string) {
    const [before, after] = [words(current().html), words(html)]
    before.filter(word => !after.includes(word)).forEach(word => removed.add(word))
    after.filter(word => !before.includes(word)).forEach(word => removed.delete(word))
    const at = current()
    Object.assign(at, { html, version: at.version + 1 })
    fromOutside.add(texts.hash(html))
    api.history.push(html)
    trace.push(`outside: ${label}`)
  }

  function userEdit(server: Server, change: (tr: Transform) => unknown, label: string) {
    const tr = new Transform(texts.read(server.doc))
    if (!server.doc.getXmlFragment(FIELD).length || change(tr) === false || !tr.docChanged) {
      return false
    }
    server.doc.transact(() => updateYFragment(server.doc, server.doc.getXmlFragment(FIELD), tr.doc, { mapping: new Map(), isOMark: new Map() }), 'user')
    trace.push(label)
    return true
  }

  function outsideEdit(change: (tr: Transform) => unknown, label: string) {
    const tr = new Transform(texts.parse(current().html))
    if (change(tr) === false || !tr.docChanged) {
      return false
    }
    outside(texts.serialize(tr.doc), label)
    return true
  }

  const synced = (server: Server) => !deliveries.some(delivery => delivery.to === server || delivery.from === server)

  const world = {
    verbose: false,
    api,
    servers,
    trace,
    start: startServer,
    type(at: number, where: 'start' | 'end' = 'end', pick = -1) {
      const word = `t${counter + 1}`
      const done = userEdit(servers[at]!, (tr) => {
        const block = textblocks(tr.doc).at(pick % (textblocks(tr.doc).length || 1))
        if (!block) {
          return false
        }
        const empty = !block.node.content.size
        tr.insert(where === 'end' ? block.pos + 1 + block.node.content.size : block.pos + 1, texts.schema.text(empty ? word : where === 'end' ? ` ${word}` : `${word} `))
      }, `server ${at} types ${word}`)
      if (done && missesRetype(servers[at]!.doc)) {
        excused.add(word)
        trace.push(`${word} may be lost: it went into a block whose type another server changed at the same time, and the type change replaces the block`)
      }
      return done ? (typed.push(word), counter++, word) : undefined
    },
    newParagraph(at: number, pick?: number) {
      const word = `t${counter + 1}`
      const done = userEdit(servers[at]!, (tr) => {
        const block = pick === undefined ? undefined : textblocks(tr.doc).at(pick % textblocks(tr.doc).length)
        tr.insert(block ? block.pos + block.node.nodeSize : tr.doc.content.size, texts.schema.nodes.paragraph!.create(null, texts.schema.text(word)))
      }, `server ${at} types ${word} in a new paragraph`)
      return done ? (typed.push(word), counter++, word) : undefined
    },
    erase(at: number, pick: number) {
      let word = ''
      return userEdit(servers[at]!, (tr) => {
        const all = wordsIn(tr.doc)
        const found = all[pick % (all.length || 1)]
        if (!found) {
          return false
        }
        word = found.word
        const text = tr.doc.textBetween(found.from - 1, Math.min(found.to + 1, tr.doc.content.size), '\n', '\n')
        tr.delete(text.startsWith(' ') ? found.from - 1 : found.from, !text.startsWith(' ') && text.endsWith(' ') ? found.to + 1 : found.to)
        removed.add(word)
      }, `server ${at} erases a word`) && (trace[trace.length - 1] += ` ${word}`, true)
    },
    retype(at: number, pick: number) {
      return synced(servers[at]!) && userEdit(servers[at]!, (tr) => {
        const block = textblocks(tr.doc)[pick % textblocks(tr.doc).length]!
        const heading = block.node.type.name === 'heading'
        tr.setBlockType(block.pos + 1, block.pos + 1, heading ? texts.schema.nodes.paragraph! : texts.schema.nodes.heading!, heading ? null : { level: 2 })
      }, `server ${at} changes a block's type`) && (retypes.push({ client: servers[at]!.doc.clientID, clock: Y.decodeStateVector(Y.encodeStateVector(servers[at]!.doc)).get(servers[at]!.doc.clientID) ?? 0 }), true)
    },
    mark(at: number, pick: number) {
      return userEdit(servers[at]!, (tr) => {
        const all = wordsIn(tr.doc)
        const found = all[pick % (all.length || 1)]
        return !!found && tr.addMark(found.from, found.to, texts.schema.marks.bold!.create())
      }, `server ${at} bolds a word`)
    },
    save(at: number) {
      queue(servers[at]!, 'save', () => servers[at]!.field.save('cookie'))
      trace.push(`server ${at} saves`)
    },
    keep(at: number) {
      const replaced = outsideOf(servers[at]!.records).get('replaced') as Replaced | undefined
      if (!replaced || replaced.kept) {
        return false
      }
      queue(servers[at]!, 'keep', async () => (await servers[at]!.field.keepMine('cookie', replaced.id)) && words(replaced.html).forEach(word => (replacedWords.delete(word), removed.delete(word))))
      trace.push(`server ${at} is told to keep what ${replaced.id} replaced`)
      return true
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
      due.forEach(({ to: server, update, replacing }) => servers.includes(server) && Y.applyUpdate(server.doc, update, replacing ? 'redis replacing' : 'redis'))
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
    deleteDraft() {
      if (!api.draft) {
        return false
      }
      const live = words(api.live.html)
      ;[...words(api.draft.html), ...servers.flatMap(server => words(texts.toHtml(server.doc)))].filter(word => !live.includes(word)).forEach(word => removed.add(word))
      api.gone.add(api.draft.iri)
      api.draft = undefined
      api.history.push(api.live.html)
      trace.push('outside: delete draft')
      return true
    },
    async cold() {
      if (servers.some(server => server.busy)) {
        return false
      }
      const count = servers.length
      for (let index = 0; index < count; index++) {
        world.save(index)
        await world.settle()
      }
      world.dropRedis()
      servers.forEach(server => server.doc.destroy())
      servers.length = 0
      for (let index = 0; index < count; index++) {
        startServer(index)
        await world.settle()
      }
      trace.push('every server unloads, then opens the text cold')
      return true
    },
    outsideAdds(pick = -1) {
      const word = `o${++counter}`
      outsideWords.add(word)
      outsideEdit((tr) => {
        const block = textblocks(tr.doc).at(pick % textblocks(tr.doc).length)!
        tr.insert(block.pos + 1 + block.node.content.size, texts.schema.text(block.node.content.size ? ` ${word}` : word))
      }, `edit adds ${word}`)
      return word
    },
    outsideRemoves(pick: number) {
      return outsideEdit((tr) => {
        const all = wordsIn(tr.doc)
        const found = all[pick % (all.length || 1)]
        if (!found) {
          return false
        }
        const text = tr.doc.textBetween(found.from - 1, Math.min(found.to + 1, tr.doc.content.size), '\n', '\n')
        tr.delete(text.startsWith(' ') ? found.from - 1 : found.from, !text.startsWith(' ') && text.endsWith(' ') ? found.to + 1 : found.to)
      }, 'edit removes a word')
    },
    outsideCuts(pick: number) {
      return outsideEdit(tr => withoutBlock(tr, textblocks(tr.doc)[pick % textblocks(tr.doc).length]!.pos), 'edit removes a block')
    },
    outsideBolds(pick: number) {
      return outsideEdit((tr) => {
        const all = wordsIn(tr.doc)
        const found = all[pick % (all.length || 1)]
        return !!found && tr.addMark(found.from, found.to, texts.schema.marks.bold!.create())
      }, 'edit bolds a word')
    },
    restore(pick: number) {
      outside(api.history[pick % api.history.length]!, 'restore')
    },
    reload(at: number) {
      if (servers[at]!.busy) {
        return false
      }
      const others = servers.filter(other => other !== servers[at]).flatMap(other => other.words)
      servers[at]!.words.filter(word => !others.includes(word)).forEach(word => onlyInFlight.add(word))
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
          return !!world.newParagraph(index, pick)
        case 'erase':
          return world.erase(index, pick)
        case 'retype':
          return world.retype(index, pick)
        case 'mark':
          return world.mark(index, pick)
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
          const { to, update, replacing } = deliveries.splice(pick % deliveries.length, 1)[0]!
          servers.includes(to) && Y.applyUpdate(to.doc, update, replacing ? 'redis replacing' : 'redis')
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
        case 'deleteDraft':
          return world.deleteDraft()
        case 'edit':
          world.outsideAdds(pick)
          return true
        case 'remove':
          return world.outsideRemoves(pick)
        case 'cut':
          return world.outsideCuts(pick)
        case 'bold':
          return world.outsideBolds(pick)
        case 'restore':
          world.restore(pick)
          return true
        case 'reload':
          return world.reload(index)
        case 'cold':
          return await world.cold()
        case 'keep':
          return world.keep(index)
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
        const lost = [...typed, ...outsideWords].filter(word => !removed.has(word) && !replacedWords.has(word) && !excused.has(word) && !seen.includes(word))
        const twice = [...new Set(seen)].filter(word => seen.filter(other => other === word).length > 1)
        const back = [...new Set(seen)].filter(word => removed.has(word))
        lost.length && found.push(`${where} lost ${lost.join(' ')}`)
        twice.length && found.push(`${where} repeats ${twice.join(' ')}`)
        back.length && found.push(`${where} brings back ${back.join(' ')}`)
      }
      found.push(...servers.flatMap(server => server.failures.filter(failure => !failure.includes('Others kept saving first'))))
      return found
    },
  }
  return world
}

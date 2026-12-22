// Several servers holding one field's shared text over a fake API with the real one's rules, step by step.
import * as Y from 'yjs'
import { Transform } from '@tiptap/pm/transform'
import type { Node } from '@tiptap/pm/model'
import { updateYFragment } from '@tiptap/y-tiptap'
import { createSharedField } from '../../src/runtime/server/shared-field'
import type { FieldApi } from '../../src/runtime/server/shared-field'
import { createTexts } from '../../src/runtime/server/text'
import { FIELD } from '../../src/runtime/server/y-document'
import { invalidState } from './collaboration-state'

export const LIVE = '/_api/component/html_contents/0a4b7c1e-live'
export const texts = createTexts([])

export type Kind = 'type' | 'paragraph' | 'erase' | 'retype' | 'mark' | 'save' | 'refresh' | 'deliver' | 'apply' | 'answer' | 'publish' | 'edit' | 'remove' | 'cut' | 'bold' | 'restore' | 'reload'
export const NESTED = '<h2>Start</h2><p>Start</p><ul><li><p>Start</p></li><li><p>Start</p></li></ul><blockquote><p>Start</p><p>Start</p></blockquote>'
export interface Op { kind: Kind, at: number, pick: number }

export const words = (html: string | null | undefined): string[] => (html ?? '').match(/\b[tox]\d+\b/g) ?? []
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
      savedErases(html)
      return itemNow()
    }
    const at = current()
    if (version !== at.version) {
      throw refused(412)
    }
    Object.assign(at, { html, version: at.version + 1 })
    api.history.push(html)
    savedErases(html)
    return itemNow()
  }

  function savedErases(html: string) {
    [...erasedUnsaved].filter(word => !words(html).includes(word)).forEach(word => erasedUnsaved.delete(word))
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

  const outsideWords = new Set<string>()
  const typed: string[] = []
  const trace: string[] = []
  const removed = new Set<string>()
  const erased = new Set<string>()
  const mayComeBack = new Set<string>()
  const rewrites: { kind: string, version: number }[] = []
  const cuts: { kind: string, version: number }[] = []
  const typedWhileCut = new Set<string>()
  const erasedUnsaved = new Set<string>()
  const mayBeGone = new Set<string>()
  let deliveries: { from?: Server, to: Server, update: Uint8Array }[] = []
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
      origin !== 'redis' && servers.filter(other => other !== server).forEach(other => deliveries.push({ from: server, to: other, update }))
    })
    servers.filter(other => other !== server).forEach(other => deliveries.push({ to: server, update: Y.encodeStateAsUpdate(other.doc) }))
    queue(server, 'load', () => server.field.load('cookie'))
    trace.push(`server ${index} loads`)
  }

  function outside(html: string, label: string) {
    const [before, after] = [words(current().html), words(html)]
    before.filter(word => !after.includes(word)).forEach(word => removed.add(word))
    after.filter(word => !before.includes(word)).forEach(word => (removed.delete(word), erasedUnsaved.has(word) && mayBeGone.add(word)))
    const kept = textblocks(texts.parse(html)).map(({ node }) => node.textContent)
    const changed = textblocks(texts.parse(current().html)).filter(({ node }) => !kept.includes(node.textContent))
    changed.forEach(({ node }) => words(node.textContent).filter(word => erased.has(word)).forEach(word => mayComeBack.add(word)))
    const fewer = textblocks(texts.parse(html)).length < textblocks(texts.parse(current().html)).length
    const at = current()
    Object.assign(at, { html, version: at.version + 1 })
    const place = { kind: api.draft ? api.draft.iri : 'l', version: at.version }
    changed.length && rewrites.push(place)
    fewer && cuts.push(place)
    fewer && typed.filter(word => !before.includes(word) && servers.some(server => !words(texts.toHtml(server.doc) ?? '').includes(word))).forEach(word => typedWhileCut.add(word))
    api.history.push(html)
    trace.push(`outside: ${label}`)
  }

  function takingIn(server: Server, changes = rewrites) {
    const last = changes.at(-1)
    const seen = [...server.doc.getMap('cwa:stored').keys()].filter(key => key.startsWith('@')).map(key => key.slice(1).split(' '))
    return !!last && !seen.some(([kind, version]) => kind === last.kind && Number(version) >= last.version)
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
      done && takingIn(servers[at]!, cuts) && typedWhileCut.add(word)
      return done ? (typed.push(word), counter++, word) : undefined
    },
    newParagraph(at: number, pick?: number) {
      const word = `t${counter + 1}`
      const done = userEdit(servers[at]!, (tr) => {
        const block = pick === undefined ? undefined : textblocks(tr.doc).at(pick % textblocks(tr.doc).length)
        tr.insert(block ? block.pos + block.node.nodeSize : tr.doc.content.size, texts.schema.nodes.paragraph!.create(null, texts.schema.text(word)))
      }, `server ${at} types ${word} in a new paragraph`)
      done && takingIn(servers[at]!, cuts) && typedWhileCut.add(word)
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
        erased.add(word)
        erasedUnsaved.add(word)
        takingIn(servers[at]!) && mayComeBack.add(word)
      }, `server ${at} erases a word`) && (trace[trace.length - 1] += ` ${word}`, true)
    },
    retype(at: number, pick: number) {
      return synced(servers[at]!) && userEdit(servers[at]!, (tr) => {
        const block = textblocks(tr.doc)[pick % textblocks(tr.doc).length]!
        const heading = block.node.type.name === 'heading'
        tr.setBlockType(block.pos + 1, block.pos + 1, heading ? texts.schema.nodes.paragraph! : texts.schema.nodes.heading!, heading ? null : { level: 2 })
      }, `server ${at} changes a block's type`)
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
        const lost = [...typed, ...outsideWords].filter(word => !removed.has(word) && !mayBeGone.has(word) && !seen.includes(word))
        const twice = [...new Set(seen)].filter(word => seen.filter(other => other === word).length > 1)
        const back = [...new Set(seen)].filter(word => removed.has(word) && !mayComeBack.has(word))
        const [whileCut, otherwise] = [lost.filter(word => typedWhileCut.has(word)), lost.filter(word => !typedWhileCut.has(word))]
        otherwise.length && found.push(`${where} lost ${otherwise.join(' ')}`)
        whileCut.length && found.push(`${where} lost ${whileCut.join(' ')}, typed while a change from outside that removed a block was on its way, or not yet on every server when it was made`)
        twice.length && found.push(`${where} repeats ${twice.join(' ')}`)
        back.length && found.push(`${where} brings back ${back.join(' ')}`)
      }
      found.push(...servers.flatMap(server => server.failures.filter(failure => !failure.includes('Others kept saving first'))))
      return found
    },
  }
  return world
}

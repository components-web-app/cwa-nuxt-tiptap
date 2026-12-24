// Several servers holding the shared texts of one field's versions over the one fake API and one Redis, each API call, Redis message and stretch of time a step.
import * as Y from 'yjs'
import { vi } from 'vitest'
import { Transform } from '@tiptap/pm/transform'
import type { Node } from '@tiptap/pm/model'
import { updateYFragment } from '@tiptap/y-tiptap'
import { ASKING_MS, createSharedField, statusOf, TextEnded } from '../../src/runtime/server/text/shared-field'
import type { EndedFor, FieldApi } from '../../src/runtime/server/text/shared-field'
import { createTexts } from '../../src/runtime/server/text/text'
import { FIELD } from '../../src/runtime/server/text/y-document'
import { createRecords, outsideOf, readRow, viewOf } from '../../src/runtime/server/text/records'
import { createServerStates, leave, mineOf, RENEW_MS, statesOf, whileSaving } from '../../src/runtime/server/text/server-state'
import type { ServerStates } from '../../src/runtime/server/text/server-state'
import type { Replaced } from '../../src/runtime/server/text/records'
import { createBusyHold, HOLD_MS } from '../../src/runtime/server/saving/busy-hold'
import { createTyping } from '../../src/runtime/server/saving/typing'
import { createCatchUp, REQUESTS } from '../../src/runtime/server/linking/peer-catch-up'
import type { Bus } from '../../src/runtime/server/linking/peer-catch-up'
import { createRecordsLink } from '../../src/runtime/server/linking/records-link'
import type { HoldReason } from '../../src/runtime/co-editing/records'
import type { $Fetch } from 'ofetch'
import { createFieldApi } from '../../src/runtime/server/saving/api'
import { createFakeCwaApi } from './fake-cwa-api'
import type { FetchOptions } from './fake-cwa-api'
import { httpError } from './http-error'

export const LIVE = '/_api/component/html_contents/0a4b7c1e-live'
export const texts = createTexts([])

export type Kind = 'type' | 'paragraph' | 'erase' | 'retype' | 'mark' | 'save' | 'refresh' | 'deliver' | 'apply' | 'answer' | 'publish' | 'deleteDraft' | 'edit' | 'remove' | 'cut' | 'bold' | 'restore' | 'reload' | 'cold' | 'keep'
  | 'theirs' | 'close' | 'hold' | 'release' | 'flush' | 'fail' | 'crash' | 'redisDown' | 'redisUp' | 'lose' | 'wait'
export const NESTED = '<h2>Start</h2><p>Start</p><ul><li><p>Start</p></li><li><p>Start</p></li></ul><blockquote><p>Start</p><p>Start</p></blockquote>'
export interface Op { kind: Kind, at: number, pick: number }

export const EPOCH = Date.UTC(2026, 11, 23)
const nameOf = (iri: string) => `text ${iri}`
const ELSEWHERE_MS = 8_000
const WAITS = [300, 2_100, HOLD_MS + 100, ASKING_MS + 100]
const FAULTS = [503, undefined, 403, 'lost'] as const
const QUIET_ROUNDS = 4

export const words = (html: string | null | undefined): string[] => (html ?? '').replace(/<\/?strong>/g, '').match(/\b[tox]\d+\b/g) ?? []
const within = (word: string, letters: string) => [...word].every(letter => letters.includes(letter) && ((letters = letters.replace(letter, '')), true))
export const tick = async () => {
  await new Promise(resolve => setImmediate(resolve))
  vi.advanceTimersByTime(0)
}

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

interface Call { from: number, server: Server, label: string, run: () => unknown, outcome?: { value?: unknown, error?: unknown }, resolve: (value: unknown) => void, reject: (error: unknown) => void }
interface Process { id: string, redis: { source: 'redis' }, dead: boolean, docs: Map<string, Y.Doc>, catchUp: ReturnType<typeof createCatchUp>, link: ReturnType<typeof createRecordsLink> }
interface Window { id: number, doc: Y.Doc }
interface Server {
  index: number
  iri: string
  process: Process
  doc: Y.Doc
  records: Y.Doc
  states: ServerStates
  field: ReturnType<typeof createSharedField>
  hold: ReturnType<typeof createBusyHold<Window>>
  typing: ReturnType<typeof createTyping<Y.Doc>>
  person: { key: string }
  window: Window
  connection: { source: 'connection', connection: { context: { key: string } } }
  keeping: { source: 'local', context: { key: string }, keep: true }
  unlink: () => void
  chain: Promise<unknown>
  pending: number
  unsure: boolean
  lastSaved?: string
  loaded: boolean
  stateAhead: boolean
  reachedAll: boolean
  dead: boolean
  failures: string[]
  outside: number
  words: string[]
}
interface Version { html: string, version: number }
type Delivery = { kind: 'text', from?: Server, to: Server, update: Uint8Array, replacing?: boolean, takingBack?: boolean } | { kind: 'bus', from: Process, to: Process, channel: string, message: string, handler: (channel: string, message: string) => unknown }

export interface Start { live?: Version, draft?: Version & { iri: string }, state?: { html: string, htmlHash: string, version: number } }

const REDIS = { source: 'redis' }
const REPLACING = { source: 'redis', replacing: true }
const isRedis = (origin: unknown) => (origin as { source?: string } | null)?.source === 'redis'

export interface Faults { lossy?: () => boolean, skew?: Record<number, number> }

export function createWorld(start: Start = {}, { lossy, skew = {} }: Faults = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: EPOCH })
  const history: string[] = []
  let running: Server | undefined
  const core = createFakeCwaApi({
    iri: LIVE,
    live: start.live ?? { html: '<p>Start</p>', version: 1 },
    draft: start.draft,
    state: start.state && { state: Buffer.from(texts.seed(start.state.html)).toString('base64'), htmlHash: start.state.htmlHash, version: start.state.version },
    draftIri: (_, made) => `/_api/component/html_contents/d${made}`,
    saved: (html) => {
      history.push(html)
      running && (running.lastSaved = texts.hash(html))
    },
  })
  const api = Object.assign(core.api, { history })
  history.push(api.draft?.html ?? api.live.html)
  const calls: Call[] = []
  const current = () => api.draft ?? api.live
  const labelOf = (request: string, method = 'GET') => request.includes('collaboration_states')
    ? { GET: 'get state', PATCH: 'write state', POST: 'create state' }[method]!
    : method === 'GET' ? 'get' : `write ${request.replace(/.*\//, '')}`

  const injected = new WeakSet<object>()
  let fault: { status: typeof FAULTS[number], left: number } | undefined

  function apiFor(server: Server): FieldApi {
    return createFieldApi(cookie => ((request: string, options?: FetchOptions) => new Promise((resolve, reject) => {
      calls.push({ from: server.index, server, label: labelOf(request, options?.method), run: () => structuredClone(core.handle(cookie, request, options)), resolve, reject })
    })) as unknown as $Fetch)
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
  const unrelayed = new Set<string>()
  const halfSaved = new Set<string>()
  const mayRepeat = new Set<string>()
  const violations = new Set<string>()
  const retypes: { client: number, clock: number }[] = []
  const missesRetype = (server: Server) => retypes.some(({ client, clock }) => client !== server.window.id && (Y.decodeStateVector(Y.encodeStateVector(server.doc)).get(client) ?? 0) < clock)
  const leftovers = (html: string | null, erased = true) => (html ?? '').replace(/<\/?strong>/g, '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(token => token && token !== 'Start' && ((!typed.includes(token) && !outsideWords.has(token)) || (erased && removed.has(token)))).join('')
  const noteExcused = (doc: Y.Doc) => {
    const html = texts.toHtml(doc)
    const seen = words(html)
    for (const word of typed.filter(word => !seen.includes(word) && !removed.has(word) && !excused.has(word) && !unheard.has(word) && within(word.slice(1), leftovers(html)))) {
      excused.add(word)
      trace.push(`${word} is garbled: a text diff handed letters between it and a word erased beside it at the same time`)
    }
  }
  let deliveries: Delivery[] = []
  const servers: Server[] = []
  const processes: Process[] = []
  const subscribed = new Map<string, { process: Process, handler: (channel: string, message: string) => unknown }[]>()
  const readies: { process: Process, listener: () => void }[] = []
  const closed = new Set<number>()
  const dropped = new Set<number>()
  const crashed = new Set<number>()
  const gone = new Set<number>()
  const holders = new Map<string, number>()
  const holdersOf = new Map<string, number>()
  let redisDown = false
  let losing = lossy
  const missed = new Set<Process>()
  let takingBack = false
  const takeBacks: Uint8Array[] = []
  let counter = 0
  let generation = 0
  const restarts: (() => void)[] = []
  const endedBy = new Map<string, 'publish' | 'delete'>()
  const textNow = () => api.draft?.iri ?? LIVE

  const live = () => servers.filter(server => !server.dead)
  const beside = (server: Server) => live().filter(other => other !== server && other.iri === server.iri)
  const now = () => Date.now()

  function busFor(process: Process): Bus {
    return {
      async publish(channel, message) {
        if (redisDown) {
          throw new Error('Connection is closed.')
        }
        if (process.dead) {
          return
        }
        subscribed.get(channel)?.filter(({ process: to }) => !to.dead).forEach(({ process: to, handler }) => {
          if (to !== process && losing?.()) {
            missed.add(to)
            trace.push(`redis loses a message to ${to.id}`)
            return
          }
          deliveries.push({ kind: 'bus', from: process, to, channel, message, handler })
        })
      },
      async listen(handler, channels) {
        channels.forEach(channel => subscribed.set(channel, [...subscribed.get(channel) ?? [], { process, handler }]))
      },
      async subscribers(channel) {
        if (redisDown) {
          throw new Error('Connection is closed.')
        }
        return subscribed.get(channel)?.filter(({ process: to }) => !to.dead).length ?? 0
      },
      ready: listener => readies.push({ process, listener }),
    }
  }

  function startProcess() {
    const id = `process ${++generation}`
    const process = { id, redis: { source: 'redis' as const }, dead: false, docs: new Map<string, Y.Doc>() } as Process
    const bus = busFor(process)
    process.catchUp = createCatchUp(bus, id, name => process.docs.get(name) as never, process.redis)
    process.link = createRecordsLink(bus, id, process.redis)
    processes.push(process)
    return process
  }

  function queue(server: Server, label: string, work: () => Promise<unknown>) {
    server.pending++
    server.chain = server.chain.then(work).catch((error) => {
      if (server.dead || error instanceof TextEnded) {
        return
      }
      if (injected.has(error as object)) {
        trace.push(`server ${server.index}'s ${label} fails on the API fault`)
        statusOf(error) === 403 && sendAway(server)
        return
      }
      server.failures.push(`${label}: ${(error as Error).message}`)
    }).finally(() => server.pending--)
  }

  function openWindow(server: Server, window?: Window) {
    const doc = window?.doc ?? new Y.Doc()
    server.window = window ?? { id: doc.clientID, doc }
  }

  function synced(window: Window, server: Server) {
    Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(server.doc, Y.encodeStateVector(window.doc)))
    return window.doc
  }

  function closeWindow(server: Server, why: string) {
    const window = server.window
    closed.add(window.id)
    server.hold.close(window)
    server.field.left([window.id])
    server.typing.typed(server.doc).length && world.save(server.index, 'leaving')
    trace.push(`server ${server.index}'s window ${why}`)
    openWindow(server)
  }

  function sendAway(server: Server) {
    const before = words(texts.toHtml(server.doc))
    takingBack = true
    const took = (update: Uint8Array) => takeBacks.push(update)
    server.doc.on('update', took)
    server.typing.drop(server.person.key, server.doc)
    server.doc.off('update', took)
    takingBack = false
    const after = words(texts.toHtml(server.doc))
    const elsewhere = (word: string) => live().some(other => other !== server && other.words.includes(word))
    const unseen = live().filter(other => other !== server).flatMap(other => other.words).filter(word => !before.includes(word) && !excused.has(word))
    unseen.forEach(word => excused.add(word))
    unseen.length && trace.push(`${unseen.join(' ')} may go with the typing taken back out: typed beside it before the take-back reached their servers`)
    before.filter(word => !after.includes(word)).forEach(word => (removed.add(word), (server.stateAhead || elsewhere(word)) && (halfSaved.add(word), excused.add(word))))
    closeWindow(server, 'is sent away, its unsaved typing taken back out')
  }

  function movedOn(old: Server, to: string) {
    restarts.push(() => {
      if (old.dead || servers[old.index] !== old) {
        return
      }
      const window = old.window
      stopServer(old)
      trace.push(`server ${old.index}'s text moved to ${to.replace(/.*\//, '')}, and its window goes on there with its document`)
      startServer(old.index, old.process, window, (server) => {
        const held = words(texts.toHtml(window.doc) ?? '')
        Y.applyUpdate(server.doc, Y.encodeStateAsUpdate(window.doc, Y.encodeStateVector(server.doc)), server.connection)
        held.filter(word => !server.words.includes(word)).forEach(word => world.takenOut(server, word))
      }, to)
    })
  }

  function endedOn(old: Server, typed: EndedFor[]) {
    restarts.push(() => {
      if (old.dead || servers[old.index] !== old) {
        return
      }
      const mine = typed.find(({ window }) => window === old.window.id)?.mine
      const keeps = endedBy.get(old.iri) === 'publish' && world.afterPublish === 'keep' && mine !== undefined
      if (mine === undefined && !old.loaded) {
        const stored = new Set(api.history.flatMap(words))
        const unsaved = words(texts.toHtml(old.window.doc) ?? '').filter(word => !stored.has(word) && !excused.has(word))
        unsaved.forEach(word => excused.add(word))
        unsaved.length && dropped.add(old.window.id)
        unsaved.length && trace.push(`${unsaved.join(' ')} may be lost: typed after the draft's last save in a window that moved to it, and the draft ended before its text opened (Known limits)`)
      }
      closed.add(old.window.id)
      stopServer(old)
      if (mine !== undefined && !keeps) {
        words(mine).forEach(word => removed.add(word))
      }
      trace.push(`server ${old.index}'s text ended, so its window opens the live version${mine === undefined ? '' : keeps ? ' and keeps its own text' : ' and uses theirs'}`)
      startServer(old.index, old.process, undefined, server => keeps && keepAsEdit(server, mine!), LIVE)
    })
  }

  function keepAsEdit(server: Server, mine: string) {
    const window = synced(server.window, server)
    words(texts.toHtml(window) ?? '').filter(word => !words(mine).includes(word)).forEach(word => replacedWords.add(word))
    window.transact(() => updateYFragment(window, window.getXmlFragment(FIELD), texts.parse(mine), { mapping: new Map(), isOMark: new Map() }))
    Y.applyUpdate(server.doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(server.doc)), server.connection)
    words(mine).forEach(word => (removed.delete(word), replacedWords.delete(word)))
  }

  function startServer(index: number, process = startProcess(), window?: Window, loaded: (server: Server) => void = () => {}, iri = textNow()) {
    const doc = new Y.Doc()
    doc.on('afterTransaction', (transaction: Y.Transaction) => transaction.origin !== servers[index]?.connection && noteExcused(doc))
    const records = createRecords()
    const states = createServerStates(records)
    const person = { key: `person ${index}` }
    const server = {
      index,
      iri,
      process,
      doc,
      records,
      states,
      person,
      connection: { source: 'connection', connection: { context: person } },
      keeping: { source: 'local', context: person, keep: true },
      chain: Promise.resolve(),
      pending: 0,
      unsure: false,
      loaded: false,
      dead: false,
      failures: [],
      outside: 0,
      words: [],
    } as unknown as Server
    openWindow(server, window)
    Object.assign(doc, { awareness: { getStates: () => new Map(server.dead ? [] : [[server.window.id, {}]]) } })
    const outsideTaken = (html: string | null | undefined) => {
      server.outside++
      const question = outsideOf(records).get('replaced') as Replaced | undefined
      trace.push(`server ${index} applies a change from outside${question && !question.kept ? `, asking ${question.asked.join(' ')} about ${question.id}` : ''}`)
      for (const word of [...unrelayed].filter(word => !server.reachedAll && !server.words.includes(word) && !excused.has(word))) {
        excused.add(word)
        trace.push(`${word} may be lost: Redis dropped it on its way, so the server applying a change from outside could not ask for it`)
      }
      for (const word of [...onlyInFlight].filter(word => !live().some(other => other.words.includes(word)))) {
        excused.add(word)
        trace.push(`${word} may be lost: its server restarted before any other held it, so it was still crossing Redis when a change from outside was applied`)
      }
      live().filter(other => other !== server).flatMap(other => other.words).filter(word => !server.words.includes(word) && !replacedWords.has(word)).forEach(word => unheard.add(word))
      fromOutside.has(texts.hash(html)) || server.failures.push(`took ${html}, which nothing outside stored, for a change from outside`)
      words(html).filter(word => words(current().html).includes(word)).forEach(word => removed.delete(word))
      question && !question.kept && question.htmls.flatMap(({ html: theirs }) => words(theirs)).filter(word => !words(html).includes(word)).forEach(word => replacedWords.add(word))
    }
    server.field = createSharedField(doc, iri, 'html', apiFor(server), texts, 'server', {
      outside: outsideTaken,
      moved: to => movedOn(server, to),
      ended: typed => endedOn(server, typed),
      windows: () => [server.window.id],
      catchUp: async () => {
        const windows = await process.catchUp(nameOf(iri), doc)
        server.reachedAll = holdsAll(server)
        return windows
      },
      records,
      states,
    })
    server.hold = createBusyHold<Window>(states, { now: () => now() + (skew[index] ?? 0), free: () => server.typing.typed(doc).length && world.save(index) })
    server.typing = createTyping<Y.Doc>()
    server.typing.watch(doc, () => server.field.waiting(), () => trace.push(`server ${index} tells window ${server.window.id} its typing was taken out`))
    process.docs.set(nameOf(iri), doc)
    server.unlink = process.link.link(nameOf(iri), records, states)
    servers[index] = server
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const [before, after] = [server.words, words(texts.toHtml(doc))]
      server.words = after
      after.forEach(word => onlyInFlight.delete(word))
      ;[...unrelayed].filter(word => live().every(other => other.words.includes(word))).forEach(word => unrelayed.delete(word))
      const replacing = origin === 'server' || origin === server.keeping || origin === REPLACING
      replacing && before.filter(word => !after.includes(word)).forEach(word => replacedWords.add(word))
      if (!isRedis(origin) && !redisDown) {
        const changed = replacing && before.join() !== after.join()
        beside(server).forEach(other => deliveries.push({ kind: 'text', from: server, to: other, update, replacing: changed, takingBack }))
      }
    })
    redisDown || beside(server).forEach(other => deliveries.push({ kind: 'text', to: server, update: Y.encodeStateAsUpdate(other.doc) }))
    const load = () => queue(server, 'load', async () => {
      try {
        await process.link.catchUp(nameOf(iri), records)
        await server.field.load('cookie')
        server.loaded = true
        trace.push(`server ${index} has loaded`)
        loaded(server)
      }
      catch (error) {
        if (error instanceof TextEnded) {
          trace.push(`server ${index} finds ${iri.replace(/.*\//, '')} gone as it loads`)
          return
        }
        if (!injected.has(error as object) || server.dead) {
          throw error
        }
        trace.push(`server ${index}'s load fails on the API fault, and its window connects again`)
        load()
      }
    })
    load()
    trace.push(`server ${index} loads`)
    return server
  }

  function published() {
    const draft = api.draft?.iri
    const done = api.publish()
    done && draft && endedBy.set(draft, 'publish')
    done && fromOutside.add(texts.hash(api.live.html))
    return done
  }

  function stopServer(server: Server) {
    server.dead = true
    gone.add(server.records.clientID)
    server.hold.stop()
    leave(server.states, server.unlink)
    server.process.docs.get(nameOf(server.iri)) === server.doc && server.process.docs.delete(nameOf(server.iri))
    calls.filter(call => call.server === server).forEach(call => calls.splice(calls.indexOf(call), 1))
    deliveries = deliveries.filter(delivery => delivery.kind !== 'text' || delivery.to !== server)
    server.doc.destroy()
    server.records.destroy()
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
    if (!server.loaded) {
      return false
    }
    const window = synced(server.window, server)
    const tr = new Transform(texts.read(window))
    if (!window.getXmlFragment(FIELD).length || change(tr) === false || !tr.docChanged) {
      return false
    }
    window.transact(() => updateYFragment(window, window.getXmlFragment(FIELD), tr.doc, { mapping: new Map(), isOMark: new Map() }))
    Y.applyUpdate(server.doc, Y.encodeStateAsUpdate(window, Y.encodeStateVector(server.doc)), server.connection)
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

  const holdsAll = (server: Server) => {
    const held = Y.decodeStateVector(Y.encodeStateVector(server.doc))
    return beside(server).every(other => [...Y.decodeStateVector(Y.encodeStateVector(other.doc))].every(([client, clock]) => (held.get(client) ?? 0) >= clock))
  }
  const settled = (server: Server) => holdsAll(server) && !deliveries.some(delivery => delivery.kind === 'text' && (delivery.to === server || delivery.from === server))

  function deliverOne(delivery: Delivery) {
    if (delivery.kind === 'text') {
      servers.includes(delivery.to) && !delivery.to.dead && Y.applyUpdate(delivery.to.doc, delivery.update, delivery.replacing ? REPLACING : REDIS)
      return
    }
    delivery.to.dead || delivery.handler(delivery.channel, delivery.message)
  }

  function savedElsewhere(server: Server) {
    const busy = () => statesOf(server.states, { others: true }).some(({ saving }) => saving)
    return new Promise<void>((resolve) => {
      const done = () => {
        if (!busy()) {
          clearTimeout(timer)
          server.states.off('change', done)
          resolve()
        }
      }
      const timer = setTimeout(() => {
        server.states.off('change', done)
        resolve()
      }, ELSEWHERE_MS)
      server.states.on('change', done)
      done()
    })
  }

  async function saveOn(server: Server) {
    const saved = server.typing.saving(server.doc)
    await whileSaving(server.states, async () => {
      await server.field.save('cookie')
      saved()
    })
  }

  const heldKeys = (server: Server) => statesOf(server.states).flatMap(({ holds }) => Object.keys(holds))

  function take(server: Server, reason: HoldReason) {
    const before = new Set(Object.keys(mineOf(server.states).holds))
    server.hold.ask(server.window, reason)
    server.hold.take(server.window, reason)
    Object.keys(mineOf(server.states).holds).filter(key => !before.has(key)).forEach(key => (holders.set(key, server.window.id), holdersOf.set(key, server.records.clientID)))
    trace.push(`server ${server.index}'s window holds the text for ${reason}`)
  }

  const holding = (server: Server) => [...holders].some(([key, window]) => window === server.window.id && heldKeys(server).includes(key))
  const questionOf = (server: Server) => outsideOf(server.records).get('replaced') as Replaced | undefined
  const askedHere = (server: Server) => {
    const question = questionOf(server)
    return question && !question.kept && question.asked.includes(server.window.id) && !question.answered?.includes(server.window.id) ? question : undefined
  }

  function check() {
    for (const server of live()) {
      const at = now()
      for (const { until } of Object.values(mineOf(server.states).holds)) {
        until <= at + (skew[server.index] ?? 0) && violations.add(`server ${server.index} keeps a hold past its 30 seconds`)
        until > at + (skew[server.index] ?? 0) + HOLD_MS && violations.add(`server ${server.index} keeps a hold longer than 30 seconds`)
      }
      const question = questionOf(server)?.by === server.states.clientID ? questionOf(server) : undefined
      question && !question.kept && (question.until ?? Infinity) <= at && violations.add(`server ${server.index} keeps a question past its 2 minutes`)
      question && !question.kept && (question.until ?? Infinity) > at + ASKING_MS && violations.add(`server ${server.index} keeps a question longer than 2 minutes`)
    }
  }

  function checkWindows() {
    const open = new Set(live().map(server => server.window.id))
    for (const server of live()) {
      for (const key of heldKeys(server)) {
        const window = holders.get(key)
        window !== undefined && closed.has(window) && !gone.has(holdersOf.get(key)!) && violations.add(`server ${server.index} keeps the hold of a window that closed`)
      }
      const question = questionOf(server)
      const waiting = question && !question.kept ? question.asked.filter(window => !question.answered?.includes(window)) : []
      waiting.length && !waiting.some(window => open.has(window) || crashed.has(window)) && violations.add(`server ${server.index} keeps a question whose every window asked closed`)
    }
  }

  const world = {
    verbose: false,
    afterPublish: 'keep' as 'keep' | 'theirs',
    api,
    servers,
    trace,
    start: (index: number) => {
      startServer(index)
    },
    type(at: number, where: 'start' | 'end' = 'end', pick = -1) {
      const word = `t${counter + 1}`
      const server = servers[at]!
      const done = userEdit(server, (tr) => {
        const block = textblocks(tr.doc).at(pick % (textblocks(tr.doc).length || 1))
        if (!block) {
          return false
        }
        const empty = !block.node.content.size
        tr.insert(where === 'end' ? block.pos + 1 + block.node.content.size : block.pos + 1, texts.schema.text(empty ? word : where === 'end' ? ` ${word}` : `${word} `))
      }, `server ${at} types ${word}`)
      if (done && missesRetype(server)) {
        excused.add(word)
        trace.push(`${word} may be lost: it went into a block whose type another server changed at the same time, and the type change replaces the block`)
      }
      done && world.takenOut(server, word)
      done && redisDown && unrelayed.add(word)
      done && world.besideTakeBack(server, word)
      return done ? (typed.push(word), counter++, word) : undefined
    },
    besideTakeBack(server: Server, word: string) {
      const reached = (update: Uint8Array) => live().every(other => Y.snapshotContainsUpdate(Y.snapshot(other.doc), update))
      takeBacks.splice(0, takeBacks.length, ...takeBacks.filter(update => !reached(update)))
      const snapshot = Y.snapshot(server.doc)
      if (takeBacks.some(update => !Y.snapshotContainsUpdate(snapshot, update))) {
        excused.add(word)
        trace.push(`${word} may be lost: it went into the text while a refused person's typing was being taken back out of it, and can go with it`)
      }
    },
    takenOut(server: Server, word: string) {
      if (!server.words.includes(word)) {
        removed.add(word)
        trace.push(`${word} is taken out: it was typed while the text waits`)
      }
    },
    newParagraph(at: number, pick?: number) {
      const word = `t${counter + 1}`
      const server = servers[at]!
      const done = userEdit(server, (tr) => {
        const block = pick === undefined ? undefined : textblocks(tr.doc).at(pick % textblocks(tr.doc).length)
        tr.insert(block ? block.pos + block.node.nodeSize : tr.doc.content.size, texts.schema.nodes.paragraph!.create(null, texts.schema.text(word)))
      }, `server ${at} types ${word} in a new paragraph`)
      done && world.takenOut(server, word)
      done && redisDown && unrelayed.add(word)
      done && world.besideTakeBack(server, word)
      return done ? (typed.push(word), counter++, word) : undefined
    },
    erase(at: number, pick: number) {
      let word = ''
      const server = servers[at]!
      const done = userEdit(server, (tr) => {
        const all = wordsIn(tr.doc)
        const found = all[pick % (all.length || 1)]
        if (!found) {
          return false
        }
        word = found.word
        const text = tr.doc.textBetween(found.from - 1, Math.min(found.to + 1, tr.doc.content.size), '\n', '\n')
        tr.delete(text.startsWith(' ') ? found.from - 1 : found.from, !text.startsWith(' ') && text.endsWith(' ') ? found.to + 1 : found.to)
      }, `server ${at} erases a word`)
      if (done) {
        trace[trace.length - 1] += ` ${word}`
        server.words.includes(word) ? trace.push(`the erasing of ${word} is taken out: the text waits`) : removed.add(word)
      }
      return done
    },
    retype(at: number, pick: number) {
      const server = servers[at]!
      return settled(server) && !server.field.waiting() && userEdit(server, (tr) => {
        const block = textblocks(tr.doc)[pick % textblocks(tr.doc).length]!
        const heading = block.node.type.name === 'heading'
        tr.setBlockType(block.pos + 1, block.pos + 1, heading ? texts.schema.nodes.paragraph! : texts.schema.nodes.heading!, heading ? null : { level: 2 })
      }, `server ${at} changes a block's type`) && (retypes.push({ client: server.window.id, clock: Y.decodeStateVector(Y.encodeStateVector(server.doc)).get(server.window.id) ?? 0 }), true)
    },
    mark(at: number, pick: number) {
      return userEdit(servers[at]!, (tr) => {
        const all = wordsIn(tr.doc)
        const found = all[pick % (all.length || 1)]
        return !!found && tr.addMark(found.from, found.to, texts.schema.marks.bold!.create())
      }, `server ${at} bolds a word`)
    },
    save(at: number, how: 'store' | 'flush' | 'leaving' = 'store') {
      const server = servers[at]!
      queue(server, 'save', async () => {
        if (how === 'store' && !server.hold.saves()) {
          trace.push(`server ${at}'s save waits for the hold`)
          return
        }
        server.loaded && await saveOn(server)
      })
      trace.push(`server ${at} saves${how === 'store' ? '' : ` as its ${how}`}`)
    },
    keep(at: number) {
      const server = servers[at]!
      const replaced = askedHere(server) ?? questionOf(server)
      if (!replaced || replaced.kept) {
        return false
      }
      queue(server, 'keep', async () => (await server.field.keepMine('cookie', replaced.id, [server.window.id], server.keeping)) && words((replaced.htmls.find(({ asked }) => asked.includes(server.window.id)) ?? replaced.htmls[0])?.html).forEach(word => (replacedWords.delete(word), removed.delete(word))))
      trace.push(`server ${at}'s window keeps what ${replaced.id} replaced`)
      return true
    },
    theirs(at: number) {
      const server = servers[at]!
      const replaced = askedHere(server)
      return !!replaced && server.field.useTheirs(replaced.id, server.window.id) && (trace.push(`server ${at}'s window uses theirs for ${replaced.id}`), true)
    },
    close(at: number) {
      const server = servers[at]!
      return server.loaded && (closeWindow(server, `closes${askedHere(server) ? ' unanswered' : ''}, and another opens`), true)
    },
    hold(at: number, pick: number) {
      const server = servers[at]!
      if (!server.loaded || holding(server)) {
        return false
      }
      const reason = (['publishing', 'deleting', 'adding'] as const)[pick % 3]!
      take(server, reason)
      reason === 'publishing' && world.flush(at)
      return true
    },
    release(at: number) {
      const server = servers[at]!
      const held = holding(server)
      held && server.hold.ask(server.window, false)
      held && [...holders.entries()].filter(([, window]) => window === server.window.id).forEach(([key]) => holders.delete(key))
      return held && (trace.push(`server ${at}'s window releases its hold`), true)
    },
    flush(at: number) {
      const server = servers[at]!
      const window = server.window
      trace.push(`server ${at} flushes for a Publish`)
      queue(server, 'flush', async () => {
        server.hold.flushed()
        let saved = true
        await saveOn(server).catch((error) => {
          saved = false
          if (!injected.has(error)) {
            throw error
          }
        })
        await savedElsewhere(server)
        server.field.newer() && await server.field.refresh('cookie')
        if (!saved || server.field.unsaved()) {
          trace.push(`server ${at}'s flush leaves typing unsaved, so its window does not publish`)
        }
        else {
          await new Promise((resolve, reject) => calls.push({ from: at, server, label: 'publish', run: () => published(), resolve, reject }))
        }
        server.window === window && world.release(at)
      })
    },
    fail(pick: number) {
      fault = { status: FAULTS[pick % FAULTS.length], left: 1 + (Math.floor(pick / FAULTS.length) % 6) }
      trace.push(`the API ${fault.status === 'lost' ? 'loses the answers' : `fails ${fault.status ?? 'to answer'}`} for the next ${fault.left} requests`)
      return true
    },
    crash(at: number) {
      const old = servers[at]!
      if (!old.loaded) {
        return false
      }
      const window = old.window
      const held = words(texts.toHtml(synced(window, old)))
      crashed.add(window.id)
      const madeOnly = old.iri === LIVE && !!api.draft && !readRow(api.state?.state)[api.draft.iri]
      const inPlay = [...words(api.draft?.html ?? ''), ...live().flatMap(server => [...server.words, ...words(texts.toHtml(server.window.doc) ?? '')])]
      const repeatable = madeOnly ? [...new Set(inPlay)].filter(word => !words(api.live.html).includes(word)) : []
      repeatable.forEach(word => (mayRepeat.add(word), halfSaved.add(word)))
      repeatable.length && trace.push(`${repeatable.join(' ')} may be repeated or come back: the server crashed after its save made the draft, before it handed its text on (Known limits)`)
      old.process.dead = true
      stopServer(old)
      trace.push(`server ${at} crashes with ${calls.length} requests in flight, and loads cold again; its window comes back`)
      startServer(at, startProcess(), window, (server) => {
        const before = server.words
        Y.applyUpdate(server.doc, Y.encodeStateAsUpdate(window.doc, Y.encodeStateVector(server.doc)), server.connection)
        trace.push(`server ${at}'s window syncs what it holds`)
        held.filter(word => !before.includes(word) && !server.words.includes(word)).forEach(word => world.takenOut(server, word))
        const erased = before.filter(word => !held.includes(word) && !server.words.includes(word))
        erased.forEach(word => removed.add(word))
        erased.length && trace.push(`${erased.join(' ')} erased again: the window had erased them before its server crashed`)
      })
      return true
    },
    redisDown() {
      if (redisDown) {
        return false
      }
      redisDown = true
      world.dropRedis()
      trace.push('redis goes away and drops what it had')
      return true
    },
    redisUp() {
      if (!redisDown) {
        return false
      }
      redisDown = false
      trace.push('redis is back')
      readies.filter(({ process }) => !process.dead).forEach(({ listener }) => listener())
      return true
    },
    lose(pick: number) {
      const catchUps = deliveries.filter((delivery): delivery is Extract<Delivery, { kind: 'bus' }> => delivery.kind === 'bus' && (delivery.channel.startsWith(REQUESTS) || delivery.message.includes('"nonce"')))
      const lost = catchUps[pick % (catchUps.length || 1)]
      return !!lost && (deliveries.splice(deliveries.indexOf(lost), 1), trace.push(`redis loses a catch-up message to ${lost.to.id}`), true)
    },
    elapse(ms: number) {
      for (let left = ms; left > 0; left -= RENEW_MS) {
        vi.advanceTimersByTime(Math.min(left, RENEW_MS))
        left > RENEW_MS && world.carry()
      }
    },
    carry() {
      const messages = deliveries.filter(delivery => delivery.kind === 'bus')
      deliveries = deliveries.filter(delivery => delivery.kind !== 'bus')
      messages.forEach(deliverOne)
    },
    wait(pick: number) {
      const ms = WAITS[pick % WAITS.length]!
      world.elapse(ms)
      trace.push(`${ms} ms pass`)
      return true
    },
    refresh(at: number) {
      const server = servers[at]!
      queue(server, 'refresh', async () => server.loaded && await server.field.refresh('cookie'))
      trace.push(`server ${at} refreshes`)
    },
    pending: (from?: number) => calls.filter(call => from === undefined || call.from === from),
    applyCall(call: Call) {
      const faulty = fault && fault.left > 0 && call.label !== 'publish' ? fault : undefined
      faulty && faulty.left--
      try {
        if (faulty && faulty.status !== 'lost') {
          throw httpError(faulty.status, undefined, { request: call.label })
        }
        running = call.server
        call.outcome = { value: call.run() }
        running = undefined
        call.label === 'get' && (call.server.lastSaved = texts.hash(current().html))
        if (call.label === 'write state') {
          call.server.stateAhead = true
        }
        else if (call.label.startsWith('write ')) {
          call.server.stateAhead = false
          call.server.unsure = !!faulty
        }
        if (faulty) {
          throw httpError(undefined, undefined, { request: call.label })
        }
      }
      catch (error) {
        running = undefined
        call.outcome = { error }
        faulty && injected.add(error as object)
      }
      trace.push(`api handles ${call.label} for server ${call.from}${call.outcome.error ? ` → ${statusOf(call.outcome.error) ?? (call.outcome.error as Error).message}` : ''}${faulty?.status === 'lost' ? ', and the answer is lost' : ''}${world.verbose ? `\n      ${world.look()}` : ''}`)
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
      for (let rounds = 0; rounds < 400; rounds++) {
        await tick()
        const call = calls.find(call => call.from === from)
        const message = deliveries.find(delivery => delivery.kind === 'bus')
        if (call) {
          call.outcome ?? world.applyCall(call)
          world.answerCall(call)
        }
        else if (message) {
          deliveries.splice(deliveries.indexOf(message), 1)
          deliverOne(message)
        }
        else if (restarts.length) {
          restarts.shift()!()
        }
        else if (!servers[from]!.pending) {
          return
        }
        else {
          world.passTime()
        }
      }
      throw new Error(`server ${from} never settled`)
    },
    passTime() {
      const before = now()
      vi.advanceTimersToNextTimer()
      now() > before && trace.push(`${now() - before} ms pass while servers wait`)
    },
    deliver(to?: number) {
      const due = deliveries.filter(delivery => to === undefined || (delivery.kind === 'text' && delivery.to === servers[to]))
      deliveries = deliveries.filter(delivery => !due.includes(delivery))
      due.forEach(deliverOne)
      trace.push(`redis delivers${to === undefined ? '' : ` to server ${to}`}`)
    },
    dropRedis() {
      deliveries = []
      live().flatMap(server => server.words).filter(word => !live().every(other => other.words.includes(word))).forEach(word => unrelayed.add(word))
      trace.push('redis restarts and drops what it had')
    },
    publish() {
      return published() && (trace.push('outside: publish'), true)
    },
    deleteDraft() {
      if (!api.draft) {
        return false
      }
      const liveWords = words(api.live.html)
      ;[...words(api.draft.html), ...live().flatMap(server => words(texts.toHtml(server.doc)))].filter(word => !liveWords.includes(word)).forEach(word => removed.add(word))
      const unsure = live().filter(server => server.unsure || calls.some(call => call.server === server))
      unsure.flatMap(server => [...server.words, ...words(texts.toHtml(server.window.doc))]).forEach(word => halfSaved.add(word))
      unsure.length && trace.push(`servers ${unsure.map(server => server.index).join(', ')} may save their words again: their save into the draft was on its way, or its answer lost`)
      endedBy.set(api.draft.iri, 'delete')
      api.discard()
      api.history.push(api.live.html)
      trace.push('outside: delete draft')
      return true
    },
    async cold() {
      if (servers.some(server => server.pending) || fault?.left) {
        return false
      }
      const count = servers.length
      for (let index = 0; index < count; index++) {
        world.save(index)
        await world.settle()
      }
      world.dropRedis()
      takeBacks.splice(0)
      servers.forEach(stopServer)
      for (let index = 0; index < count; index++) {
        startServer(index, servers[index]!.process)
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
      const html = api.history[pick % api.history.length]!
      outside(html, 'restore')
    },
    reload(at: number) {
      const server = servers[at]!
      if (server.pending || server.typing.typed(server.doc).length) {
        return false
      }
      const others = live().filter(other => other !== server).flatMap(other => other.words)
      server.words.filter(word => !others.includes(word)).forEach(word => onlyInFlight.add(word))
      closed.add(server.window.id)
      server.hold.close(server.window)
      stopServer(server)
      startServer(at, server.process)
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
          const messages = deliveries.filter(delivery => delivery.kind === 'bus')
          if (pick % 2 && messages.length) {
            deliveries = deliveries.filter(delivery => delivery.kind !== 'bus')
            messages.forEach(deliverOne)
            trace.push(`redis delivers ${messages.length} messages between the servers`)
            return true
          }
          const picked = deliveries[pick % deliveries.length]!
          const delivery = deliveries.splice(deliveries.findIndex(other => other.kind === picked.kind && other.from === picked.from && other.to === picked.to), 1)[0]!
          deliverOne(delivery)
          trace.push(delivery.kind === 'text' ? `redis delivers to server ${servers.indexOf(delivery.to)}` : `redis delivers ${delivery.channel} to ${delivery.to.id}`)
          return true
        }
        case 'apply': {
          const call = unapplied[pick % (unapplied.length || 1)]
          if (!call) {
            return false
          }
          world.applyCall(call)
          pick % 2 && world.answerCall(call)
          return true
        }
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
        case 'theirs':
          return world.theirs(index)
        case 'close':
          return world.close(index)
        case 'hold':
          return world.hold(index, pick)
        case 'release':
          return world.release(index)
        case 'flush':
          return world.hold(index, 0)
        case 'fail':
          return world.fail(pick)
        case 'crash':
          return world.crash(index)
        case 'redisDown':
          return world.redisDown()
        case 'redisUp':
          return world.redisUp()
        case 'lose':
          return world.lose(pick)
        case 'wait':
          return world.wait(pick)
      }
    },
    check,
    asking: () => live().some(server => askedHere(server)),
    look: () => `${servers.map(server => texts.toHtml(server.doc)).join(' | ')} || ${api.draft ? `draft ${api.draft.iri.replace(/.*\//, '')} v${api.draft.version}` : `live v${api.live.version}`} ${current().html} || state v${api.state?.version}`,
    async settle() {
      for (let rounds = 0; rounds < 1200; rounds++) {
        await tick()
        if (calls.length) {
          const call = calls[0]!
          call.outcome ?? world.applyCall(call)
          world.answerCall(call)
          continue
        }
        if (deliveries.length) {
          deliverOne(deliveries.shift()!)
          continue
        }
        if (restarts.length) {
          restarts.shift()!()
          continue
        }
        if (live().every(server => !server.pending)) {
          return
        }
        world.passTime()
      }
      throw new Error(`never settled: ${live().filter(server => server.pending).map(server => `server ${server.index} waits`).join(', ')}, ${vi.getTimerCount()} timers`)
    },
    async quiesce() {
      fault = undefined
      losing = undefined
      world.redisUp()
      readies.filter(({ process }) => missed.has(process) && !process.dead).forEach(({ listener }) => listener())
      missed.clear()
      await world.settle()
      check()
      checkWindows()
      world.elapse(ASKING_MS + 100)
      await world.settle()
      for (let round = 0; round < QUIET_ROUNDS; round++) {
        for (const [index, server] of servers.entries()) {
          world.refresh(index)
          await world.settle()
          queue(server, 'save', () => saveOn(server))
          await world.settle()
          trace.push(`  settled save of server ${index}: ${world.look()}`)
        }
      }
      world.elapse(ASKING_MS + 100)
      await world.settle()
      check()
    },
    views: () => live().map(server => JSON.stringify(viewOf(server.records, server.states))),
    problems() {
      const htmls = live().map(server => texts.toHtml(server.doc))
      const stored = current().html
      const found: string[] = [...violations]
      live().filter(server => server.iri !== textNow()).forEach(server => found.push(`server ${server.index} holds ${server.iri} while ${textNow()} is the version shown`))
      htmls.some(html => html !== htmls[0]) && found.push(`servers differ: ${JSON.stringify(htmls)}`)
      live().some(server => !texts.shows(server.doc, stored)) && found.push(`stored differs: ${stored} vs ${htmls[0]}`)
      for (const [where, html] of [...live().map(server => [`server ${server.index}`, texts.toHtml(server.doc)] as const), ['stored', stored] as const]) {
        const seen = words(html)
        const lost = [...typed, ...outsideWords].filter(word => !removed.has(word) && !replacedWords.has(word) && !excused.has(word) && !seen.includes(word))
        const twice = [...new Set(seen)].filter(word => !mayRepeat.has(word) && seen.filter(other => other === word).length > 1)
        const back = [...new Set(seen)].filter(word => removed.has(word) && !halfSaved.has(word) && !leftovers(html, false))
        lost.length && found.push(`${where} lost ${lost.join(' ')}`)
        twice.length && found.push(`${where} repeats ${twice.join(' ')}`)
        back.length && found.push(`${where} brings back ${back.join(' ')}`)
      }
      for (const server of live()) {
        const view = viewOf(server.records, server.states)
        ;(view.waits || view.held) && found.push(`server ${server.index} leaves its windows read-only`)
        const waiting = [...server.doc.store.pendingStructs?.missing.keys() ?? []]
        waiting.some(client => !dropped.has(client)) && found.push(`server ${server.index} holds text it cannot apply`)
        const missing = [...server.records.store.pendingStructs?.missing.keys() ?? []]
        missing.some(client => !gone.has(client)) && found.push(`server ${server.index} holds records it cannot apply`)
      }
      found.push(...live().flatMap(server => server.failures.filter(failure => !failure.includes('Others kept saving first'))))
      return found
    },
  }
  return world
}

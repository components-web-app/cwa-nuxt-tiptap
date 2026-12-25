// A seeded world of three servers, their windows, the fake API and the fake Redis co-editing one text and its draft through its owner: a chooser picks typing, closes, refusals, restores, publishes, deletes of the draft, Keep mine, Use theirs, outside writes that add, remove or change nothing, mid-op and at a takeover, refresh hints, message delivery and drops, time, pauses, crashes, Redis restarts and API faults, windows answer locks, unlocks and moves and hand their first edit of the live version to a draft as the browser does, and the invariants are checked after every step.
import { appendFileSync } from 'node:fs'
import * as Y from 'yjs'
import { decodeStateBlob } from '../../src/runtime/server/text/state-blob'
import { ownChanges } from '../../src/runtime/co-editing/own-changes'
import { parseRoom } from '../../src/runtime/co-editing/room-name'
import type { Messages } from '../../src/runtime/co-editing/protocol'
import { seedRandom } from './seeded-random'
import { createOwnerSite, LIVE } from './owner-site'
import type { Call, OwnerSite, Window } from './owner-site'

const SERVERS = ['a', 'b', 'c']
const LEAVING_MS = 10_000
const ACTING_MS = 10_000
const LOCK_EXPIRES_MS = 20_000
const HELD_JOIN_MS = 65_000
const START_MS = 15_000
const WORD = /\bw\d+\b/g

export interface Broken { invariant: string, step: number, seed: number, detail: string }

type ToWindow = Messages['toWindow']

interface Seen {
  window: Window
  opened: number
  closed?: number
  closedCall?: number
  refused?: boolean
  lost?: boolean
  writesAfterClose: number
  own: ReturnType<typeof ownChanges>
  locked?: { opId: string, at: number }
  held: string[]
  joining?: number
  conflict?: { words: string[], doc: Y.Doc }
  keeping?: { opId: string, words: string[], doc: Y.Doc, at: number, locked?: boolean, removed: string[] }
  ended?: boolean
  handedOff?: string
}

interface AdminOp { request: Awaited<ReturnType<OwnerSite['request']>>, opId: string, server: string, kind: 'restore' | 'publish' | 'delete', acted: boolean, finished: boolean }

const wordsOf = (html: string | null | undefined): string[] => (html ?? '').match(WORD) ?? []

function chooser(seed: number) {
  let state = seed >>> 0 || 1
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  return {
    chance: (odds: number) => next() < odds,
    pick: <T>(items: T[]) => items[Math.floor(next() * items.length)]!,
    between: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)),
  }
}

export async function runOwnerWorld(seed: number, steps = 120, { ops = true, versions = true } = {}) {
  seedRandom(seed)
  const choose = chooser(seed)
  const hooked: string[] = []
  const everStored = new Set<string>()
  const ownerWrites: string[] = []
  const site: OwnerSite = await createOwnerSite({
    servers: SERVERS,
    publishable: versions,
    saved: (html) => {
      wordsOf(html).forEach(word => everStored.add(word))
      ownerWrites.push(html)
    },
    hooks: server => ({
      outside: (iri) => {
        hooked.push(`${server} outside ${iri}`)
        leaversMeetOutside()
      },
      moved: iri => hooked.push(`${server} moved ${iri}`),
      log: (event, fields) => process.env.OWNER_WORLD_OWNER && hooked.push(`${server} ${event} ${JSON.stringify(fields)}`),
      failed: (iri, status, reason) => hooked.push(`${server} failed ${status} ${reason ?? ''}`),
    }),
  })
  const broken: Broken[] = []
  const seen = new Map<string, Seen>()
  const typed = new Map<string, string>()
  const erased = new Set<string>()
  const moved = new Map<string, Set<string>>()
  const excused = new Set<string>()
  const discarded = new Set<string>()
  const removedByOp = new Set<string>()
  const deletedFromDraft = new Set<string>()
  const keepable = new Set<string>()
  const outsideWords = new Set<string>()
  const crashed = new Set<string>()
  const paused = new Map<string, number>()
  const terms = new Set<number>()
  const admins: AdminOp[] = []
  const storedHistory: string[] = []
  let words = 0
  let opCount = 0
  let step = 0
  let lastTerm = 0
  let checkedCalls = 0
  let checkedWrites = 0
  let restarted = -Infinity
  let lastAct = ''
  let heldSince: number | undefined

  const trace = process.env.OWNER_WORLD_TRACE ? (line: string) => appendFileSync(process.env.OWNER_WORLD_TRACE!, `${line}\n`) : undefined
  function wordsNotShownSavedGoWhenTheyLeave(one: Seen) {
    ;[...typed].forEach(([word, cookie]) => cookie === one.window.cookie && !everStored.has(word) && excused.add(word))
  }

  function leaversMeetOutside() {
    ;[...seen.values()].filter(({ closed }) => closed !== undefined && site.clock.now() - closed <= LEAVING_MS).forEach(wordsNotShownSavedGoWhenTheyLeave)
  }

  const fail = (invariant: string, detail: string) => broken.push({ invariant, step, seed, detail })
  const live = () => SERVERS.filter(name => !crashed.has(name))
  const open = () => [...seen.values()].filter(({ closed, lost, ended }) => closed === undefined && !lost && !ended)
  const movable = () => open().filter(({ window }) => !paused.has(window.server))
  const note = (html: string | null | undefined) => {
    wordsOf(html).forEach(word => everStored.add(word))
    html && !storedHistory.includes(html) && storedHistory.push(html)
  }

  const storedHtml = () => `${site.stored() ?? ''}${site.api.draft?.html ?? ''}`
  const epochOf = (iri: string) => decodeStateBlob(site.api.stateOf(iri)?.state)?.epoch ?? 0

  site.redis.messages.hold()
  note(site.stored())

  function typeIn(one: Seen, word: string) {
    if (one.window.heard === undefined) {
      one.held.push(word)
      return
    }
    one.window.type(word)
    const { iri } = current(one)
    if (versions && iri === LIVE && !site.api.draft && one.handedOff !== one.window.room && choose.chance(0.5)) {
      one.handedOff = one.window.room
      one.window.send({ type: 'start', opId: `handoff-${++opCount}`, op: { kind: 'handoff', room: one.window.room } })
      lastAct += ` HANDOFF ${one.window.id}`
    }
  }

  function lostWords(one: Seen, doc = one.window.doc) {
    return wordsOf(site.texts.toHtml(doc)).filter(word => typed.get(word) === one.window.cookie && !everStored.has(word))
  }

  function attach(one: Seen) {
    one.window.heard = message => heard(one, message)
  }

  async function connect(one: Seen, server: string, iri: string, epoch: number, doc: Y.Doc, sameDoc = false) {
    one.joining = site.clock.now()
    const window = await site.open(server, one.window.cookie, { iri, epoch, doc })
    if (one.closed !== undefined) {
      window.close()
      return
    }
    one.window = window
    sameDoc || (one.own = ownChanges(doc, () => false))
    attach(one)
    joining(one)
  }

  function joining(one: Seen) {
    one.joining = site.clock.now()
    const window = one.window
    window.joined.then(({ moved: next, name, ended }) => {
      if (window.heard === undefined) {
        return
      }
      one.joining = undefined
      if (ended) {
        heard(one, { type: 'ended', name: ended })
        return
      }
      if (next !== undefined) {
        heard(one, { type: 'moved', epoch: next, ...(name && { name }) })
        return
      }
      if (!one.locked && !one.conflict) {
        one.held.splice(0).forEach(word => typeIn(one, word))
      }
    })
  }

  async function switchTo(one: Seen, iri: string, epoch: number, carried?: Y.Doc) {
    const old = one.window
    old.heard = undefined
    one.own.stop()
    if (carried) {
      const words = wordsOf(site.texts.toHtml(carried))
      one.conflict = { words, doc: carried }
    }
    old.close()
    one.locked = undefined
    lastAct += ` SWITCH ${old.id}->${iri.slice(-6)}@${epoch}${carried ? ' CONFLICT' : ''}`
    await connect(one, old.server, iri, epoch, new Y.Doc())
  }

  function current(one: Seen) {
    return parseRoom(one.window.room)!
  }

  function checkMove(one: Seen, shown: boolean) {
    const unsaved = lostWords(one)
    unsaved.length && !shown && fail('conflict', `${one.window.id} moved with ${unsaved.join(', ')} never saved and no conflict message`)
  }

  function heard(one: Seen, message: ToWindow) {
    trace?.(`HEARD ${one.window.id}${one.closed !== undefined ? ' closed' : ''}${one.conflict ? ' C' : ''}${one.keeping ? ' K' : ''} ${message.type} ${'opId' in message ? message.opId : ''} ${'epoch' in message ? message.epoch : ''} ${'reason' in message ? message.reason : ''}`)
    if (one.window.heard === undefined || one.closed !== undefined || one.lost || one.ended) {
      return
    }
    const room = current(one)
    switch (message.type) {
      case 'lock':
        one.keeping?.opId === message.opId && (one.keeping.locked = true)
        if (!one.locked || one.locked.opId !== message.opId) {
          one.locked = { opId: message.opId, at: site.clock.now() }
          one.window.send({ type: 'locked', opId: message.opId })
        }
        one.locked.at = site.clock.now()
        return
      case 'unlock': {
        const iri = message.name ?? room.iri
        if (one.keeping?.opId === message.opId) {
          const kept = iri !== room.iri || message.epoch > room.epoch || site.texts.toHtml(one.window.doc) === site.texts.toHtml(one.keeping.doc)
          if (!kept) {
            one.conflict = { words: one.keeping.words, doc: one.keeping.doc }
            notKept(one)
          }
          one.keeping = undefined
        }
        if (iri === room.iri && message.epoch <= room.epoch) {
          if (one.locked?.opId === message.opId) {
            one.locked = undefined
            one.conflict || one.held.splice(0).forEach(word => typeIn(one, word))
          }
          return
        }
        const lost = !one.conflict && one.own.pastBase(message.base, message.prior)
        checkMove(one, lost || !!one.conflict)
        switchTo(one, iri, message.epoch, lost ? one.window.doc : undefined)
        return
      }
      case 'moved': {
        const iri = message.name ?? room.iri
        if (iri === room.iri && message.epoch <= room.epoch) {
          return
        }
        const lost = !one.conflict && lostWords(one).length > 0
        checkMove(one, lost || !!one.conflict)
        switchTo(one, iri, message.epoch, lost ? one.window.doc : undefined)
        return
      }
      case 'ended':
        lostWords(one).length && fail('I1', `${one.window.id} ended with ${lostWords(one).join(', ')} never saved`)
        if (message.name === room.iri) {
          one.ended = true
          one.window.close()
          return
        }
        switchTo(one, message.name, epochOf(message.name))
        return
      case 'fail':
        if (one.keeping?.opId === message.opId) {
          one.conflict = { words: one.keeping.words, doc: one.keeping.doc }
          notKept(one)
          one.keeping = undefined
        }
    }
  }

  async function openWindow(at: string) {
    const window = await site.open(at, `cookie-${seen.size + 1}`, { iri: site.api.draft?.iri ?? LIVE })
    lastAct += ` OPEN ${window.id}`
    const one: Seen = { window, opened: site.clock.now(), writesAfterClose: 0, own: ownChanges(window.doc, () => false), held: [] }
    seen.set(window.cookie, one)
    attach(one)
    joining(one)
    return one
  }

  const anchor = await openWindow('a')

  function type(one: Seen) {
    if (one.conflict || one.keeping) {
      return
    }
    const word = `w${++words}`
    typed.set(word, one.window.cookie)
    lastAct += ` TYPE ${word}@${one.window.id}`
    if (one.locked || one.joining !== undefined) {
      one.held.push(word)
      return
    }
    typeIn(one, word)
  }

  function erase(one: Seen) {
    if (one.locked || one.conflict || one.joining !== undefined) {
      return
    }
    const before = new Set(wordsOf(one.window.html()))
    const last = one.window.text().match(/ w\d+$/)?.[0]
    if (!last) {
      return
    }
    lastAct += ` ERASE${last}@${one.window.id}`
    one.window.erase(last.length)
    const after = new Set(wordsOf(one.window.html()))
    before.forEach(word => after.has(word) || erased.add(word))
  }

  function split(one: Seen) {
    if (one.locked || one.conflict || one.joining !== undefined) {
      return
    }
    const html = one.window.html() ?? ''
    const at = html.lastIndexOf(' w')
    if (at <= 0) {
      return
    }
    const word = wordsOf(html.slice(at))[0]!
    moved.set(word, new Set([...moved.get(word) ?? [], one.window.id]))
    lastAct += ` SPLIT ${word}@${one.window.id}`
    site.texts.replace(one.window.doc, `${html.slice(0, at)}</p><p>${html.slice(at + 1)}`)
  }

  function deliver() {
    const waiting = site.redis.messages.waiting.filter(({ to }) => !paused.has(to.split(':')[0]!) && !paused.has(to.replace('rooms:', '')))
    if (!waiting.length) {
      return
    }
    if (choose.chance(0.5)) {
      const ready = new Set(waiting)
      site.redis.messages.deliver(message => ready.has(message))
      return
    }
    for (let count = choose.between(1, 4); count > 0; count--) {
      const one = choose.pick(waiting)
      site.redis.messages.deliver(message => message === one)
    }
  }

  function drop() {
    const waiting = site.redis.messages.waiting
    if (!waiting.length) {
      return
    }
    const one = choose.pick(waiting)
    lastAct += ` DROP ${one.channel}->${one.to}`
    site.redis.messages.drop(message => message === one)
  }

  function fault() {
    const kind = choose.pick(['412', '500', 'hang', 'lost', 'late'] as const)
    lastAct += ` FAULT ${kind}`
    const writes = (call: Call) => call.request.method !== 'GET'
    if (kind === '412') {
      site.api.conflicts++
    }
    else if (kind === '500') {
      site.fault(writes, 500)
    }
    else if (kind === 'hang') {
      site.fault(writes, 'hang')
    }
    else if (kind === 'lost') {
      site.fault(writes, 'lost')
    }
    else {
      site.fault(writes, { delay: 20_000, landsAt: choose.between(1, 30) * 1000 })
    }
  }

  async function crash() {
    const victim = choose.pick(live().filter(name => name !== 'a'))
    if (!victim || live().length < 2) {
      return
    }
    const atRowEpoch = (room: string) => (parseRoom(room)?.epoch ?? 0) >= epochOf(parseRoom(room)?.iri ?? LIVE)
    const elsewhere = new Set(live().filter(name => name !== victim).flatMap(name => [...site.server(name).rooms.docs].filter(([room]) => atRowEpoch(room)).flatMap(([, doc]) => wordsOf(site.texts.toHtml(doc)))))
    everStored.forEach(word => elsewhere.add(word))
    open().filter(({ window }) => window.server === victim).forEach((one) => {
      one.lost = true
      one.closed = site.clock.now()
      one.closedCall = site.calls.length
      one.closedCall = site.calls.length
      ;[...wordsOf(one.window.html()), ...one.held, ...one.conflict?.words ?? [], ...one.keeping?.words ?? []].forEach(word => (heldSince === undefined && elsewhere.has(word)) || excused.add(word))
    })
    crashed.add(victim)
    paused.delete(victim)
    lastAct += ` CRASH ${victim}`
    await site.crash(victim)
    choose.chance(0.3) && outsideWrite()
    choose.chance(0.3) && outsideAtTakeover()
  }

  function pause() {
    const victim = choose.pick(live().filter(name => !paused.has(name)))
    if (!victim) {
      return
    }
    paused.set(victim, site.clock.now() + choose.between(11, 20) * 1000)
    lastAct += ` PAUSE ${victim}`
    site.clock.pause(victim)
    open().filter(({ window }) => window.server === victim).forEach(({ window }) => window.offline())
  }

  async function wake(all = false) {
    for (const [name, until] of [...paused]) {
      if (all || site.clock.now() >= until) {
        paused.delete(name)
        open().filter(({ window }) => window.server === name).forEach(({ window }) => window.online())
        await site.clock.resume(name)
      }
    }
  }

  function close(one: Seen, refuse = false) {
    one.closed = site.clock.now()
    lastAct += ` ${refuse ? 'REFUSE' : 'CLOSE'} ${one.window.id}${trace ? ` room@${current(one).epoch} row@${decodeStateBlob(site.api.state?.state)?.epoch} owner@${live().map(name => site.owner(name)?.version(current(one).iri)?.epoch ?? '-').join('/')}` : ''}`
    ;[...one.held, ...one.conflict?.words ?? [], ...one.keeping?.words ?? []].forEach(word => everStored.has(word) || excused.add(word))
    const noOwnerToSave = !live().some(name => !paused.has(name) && site.owner(name)?.acting() && site.owner(name)?.version(current(one).iri)?.room === one.window.room)
    const closesBeforeAnswering = epochOf(current(one).iri) > current(one).epoch
    ;(heldSince !== undefined || noOwnerToSave) && wordsNotShownSavedGoWhenTheyLeave(one)
    closesBeforeAnswering && lostWords(one).forEach(word => excused.add(word))
    if (refuse) {
      one.refused = true
      ;[...typed].forEach(([word, cookie]) => cookie === one.window.cookie && !everStored.has(word) && excused.add(word))
      one.window.refuse()
      return
    }
    one.window.close()
  }

  async function startAdmin() {
    const at = choose.pick(live().filter(name => !paused.has(name)))
    if (!at || admins.some(({ finished }) => !finished)) {
      return
    }
    const draft = site.api.draft?.iri
    const kind = draft ? choose.pick(['restore', 'publish', 'publish', 'delete'] as const) : 'restore'
    const opId = `${kind}-${++opCount}`
    const request = await site.request(at, `admin-${opCount}`)
    seen.set(request.cookie, { window: { server: at, cookie: request.cookie } as Window, opened: site.clock.now(), writesAfterClose: 0, own: { pastBase: () => false, stop: () => {} }, held: [], ended: true })
    request.send({ type: 'start', opId, op: { kind, iri: LIVE, targetIri: kind === 'restore' ? LIVE : draft! } })
    admins.push({ request, opId, server: at, kind, acted: false, finished: false })
    lastAct += ` ${kind.toUpperCase()} ${opId}@${at}`
  }

  function notKept(one: Seen) {
    const others = [...seen.values()].filter(other => other !== one && other.keeping)
    for (const word of one.keeping!.removed.filter(word => !wordsOf(storedHtml()).includes(word))) {
      const other = others.find(other => other.keeping!.words.includes(word))
      other ? other.keeping!.removed.push(word) : removedByOp.add(word)
    }
  }

  function removes(before: string | null | undefined, after: string | null | undefined, beside?: string | null) {
    const kept = new Set([...wordsOf(after), ...wordsOf(beside)])
    wordsOf(before).filter(word => !kept.has(word)).forEach(word => removedByOp.add(word))
    kept.forEach(word => removedByOp.delete(word))
  }

  function act(admin: AdminOp) {
    const roll = choose.between(0, 9)
    if (roll < 7 && admin.kind !== 'restore') {
      checkWrites()
      const draft = site.api.draft
      if (draft && admin.kind === 'publish') {
        removes(site.stored(), draft.html)
        site.api.publish()
      }
      else if (draft) {
        removes(draft.html, site.stored())
        wordsOf(draft.html).filter(word => removedByOp.has(word)).forEach(word => deletedFromDraft.add(word))
        site.api.discard()
      }
      note(site.stored())
      admin.request.send({ type: 'done', opId: admin.opId, ok: true })
      lastAct += ` ACT ${admin.opId}`
    }
    else if (roll < 7) {
      checkWrites()
      const html = choose.pick(storedHistory)
      const draft = site.api.draft
      draft ? removes(draft.html, html, site.stored()) : removes(site.stored(), html)
      draft ? site.api.draft = { ...draft, html, version: draft.version + 1 } : site.api.live = { html, version: site.api.live.version + 1 }
      note(html)
      choose.chance(0.3) && outsideWrite()
      admin.request.send({ type: 'done', opId: admin.opId, ok: true })
      lastAct += ` ACT ${admin.opId} ${html}`
    }
    else if (roll < 9) {
      admin.request.send({ type: 'done', opId: admin.opId, ok: false })
      lastAct += ` UNDONE ${admin.opId}`
    }
    else {
      lastAct += ` SILENT ${admin.opId}`
    }
    admin.acted = true
  }

  function admin() {
    for (const one of admins.filter(({ finished }) => !finished)) {
      if (crashed.has(one.server)) {
        one.finished = true
        continue
      }
      const told = one.request.inbox.filter(message => 'opId' in message && message.opId === one.opId).map(({ type }) => type)
      if (told.includes('fail') || (one.acted && told.includes('unlock'))) {
        one.finished = true
        one.request.close()
        lastAct += ` DONE ${one.opId} ${told.join(',')}`
        const who = seen.get(one.request.cookie)
        who && Object.assign(who, { closed: site.clock.now(), closedCall: site.calls.length })
        continue
      }
      if (told.includes('go') && !one.acted) {
        act(one)
      }
    }
  }

  function writeOutside(html: string) {
    removes(site.stored(), html, site.api.draft?.html)
    site.api.live = { html, version: site.api.live.version + 1 }
    note(html)
  }

  function outsideWrite() {
    const kind = choose.pick(['add', 'add', 'same', 'remove'] as const)
    const stored = site.stored() ?? ''
    const last = stored.lastIndexOf('<p>')
    if (kind === 'same' || (kind === 'remove' && last <= 0)) {
      site.api.live = { html: stored, version: site.api.live.version + 1 }
      lastAct += ' OUTSIDE same'
    }
    else if (kind === 'remove') {
      checkWrites()
      writeOutside(stored.slice(0, last))
      lastAct += ` OUTSIDE -${stored.slice(last)}`
    }
    else {
      const word = `w${++words}`
      typed.set(word, 'outside')
      outsideWords.add(word)
      writeOutside(`${stored}<p>${word}</p>`)
      lastAct += ` OUTSIDE ${word}`
    }
    choose.chance(0.5) && hint()
  }

  function hint() {
    const one = open().find(({ window }) => window.heard && !paused.has(window.server))
    if (!one) {
      return
    }
    leaversMeetOutside()
    one.window.send({ type: 'refresh' })
    lastAct += ` HINT ${one.window.id}`
  }

  function outsideAtTakeover() {
    lastAct += ' OUTSIDE-AT-FENCE'
    site.fault(call => call.request.method === 'PATCH' && call.url.includes('/_/collaboration_states') && !('forVersion' in (call.request.body as object)), () => {
      outsideWrite()
      return undefined
    })
  }

  function answer(one: Seen) {
    const open = one.conflict!
    if (choose.chance(0.5)) {
      const opId = `keep-${++opCount}`
      checkWrites()
      const removed = open.words.filter(word => removedByOp.has(word))
      one.keeping = { opId, words: open.words, doc: open.doc, at: site.clock.now(), removed }
      one.conflict = undefined
      wordsOf(storedHtml()).forEach(word => open.words.includes(word) || keepable.add(word))
      removed.forEach(word => removedByOp.delete(word))
      one.window.send({ type: 'start', opId, op: { kind: 'keep', room: one.window.room, update: Y.encodeStateAsUpdate(open.doc) } })
      lastAct += ` KEEP ${one.window.id} [${open.words.join(',')}]`
      return
    }
    one.conflict = undefined
    open.words.forEach(word => everStored.has(word) || discarded.add(word))
    one.held.splice(0).forEach(word => typeIn(one, word))
    lastAct += ` THEIRS ${one.window.id}`
  }

  function windowsTick() {
    for (const one of open()) {
      if (one.keeping && !one.keeping.locked && site.clock.now() - one.keeping.at >= START_MS) {
        one.conflict = { words: one.keeping.words, doc: one.keeping.doc }
        notKept(one)
        one.keeping = undefined
      }
      if (one.window.cut && one.window.heard) {
        const { iri, epoch } = current(one)
        const doc = one.window.doc
        one.window.heard = undefined
        lastAct += ` RECONNECT ${one.window.id}`
        connect(one, one.window.server, iri, epoch, doc, true)
        continue
      }
      if (one.locked && site.clock.now() - one.locked.at >= LOCK_EXPIRES_MS) {
        one.locked = undefined
        one.window.send({ type: 'resync', room: one.window.room })
        one.conflict || one.held.splice(0).forEach(word => typeIn(one, word))
      }
    }
  }

  async function step1() {
    const roll = choose.between(0, 99)
    lastAct = String(roll)
    const someone = movable().length ? choose.pick(movable()) : undefined
    const asked = open().filter(one => one.conflict && one.joining === undefined && !paused.has(one.window.server))
    if (roll < 28 && someone) {
      type(someone)
    }
    else if (roll < 32 && someone) {
      erase(someone)
    }
    else if (roll < 35 && someone) {
      split(someone)
    }
    else if (roll < 40 && live().filter(name => !paused.has(name)).length) {
      await openWindow(choose.pick(live().filter(name => !paused.has(name))))
    }
    else if (roll < 44 && someone && someone !== anchor) {
      close(someone)
    }
    else if (roll < 45 && someone && someone !== anchor) {
      close(someone, true)
    }
    else if (roll < 48 && ops) {
      await startAdmin()
    }
    else if (roll < 50 && ops) {
      outsideWrite()
    }
    else if (roll < 53 && asked.length) {
      answer(choose.pick(asked))
    }
    else if (roll < 70) {
      deliver()
    }
    else if (roll < 72) {
      drop()
    }
    else if (roll < 75) {
      fault()
    }
    else if (roll < 76) {
      pause()
    }
    else if (roll < 77 && choose.chance(0.5)) {
      await crash()
    }
    else if (roll < 78 && choose.chance(0.3)) {
      lastAct += ' RESTART'
      restarted = site.clock.now()
      ;[...seen.values()].filter(({ closed }) => closed !== undefined).forEach(wordsNotShownSavedGoWhenTheyLeave)
      site.redis.restart()
    }
    else {
      await site.advance(choose.pick([50, 300, 700, 2500, 6000]))
    }
    await wake()
    admin()
    windowsTick()
  }

  function checkWrites() {
    for (const html of ownerWrites.slice(checkedWrites)) {
      const back = wordsOf(html).filter(word => removedByOp.has(word))
      back.length && fail('I7', `${back.join(', ')} came back after an op removed them: ${html}`)
    }
    checkedWrites = ownerWrites.length
  }

  function check() {
    const holding = live().some(name => site.owner(name)?.acting() && site.owner(name)?.versions().some(({ held }) => held))
    heldSince = holding ? heldSince ?? site.clock.now() : undefined
    const stored = site.stored()
    note(stored)
    note(site.api.draft?.html)
    const blob = decodeStateBlob(site.api.state?.state)
    const all = [stored, site.api.draft?.html ?? null, ...open().map(({ window }) => window.html())]
    all.forEach((html, at) => {
      const list = wordsOf(html)
      const twice = list.filter((word, index) => list.indexOf(word) !== index && (moved.get(word)?.size ?? 0) < 2)
      twice.length && fail('I2', `${at === 0 ? 'stored' : at === 1 ? 'the draft' : open()[at - 2]!.window.id} holds ${twice.join(', ')} twice`)
    })
    for (const version of [site.api.live, site.api.draft]) {
      const state = version === site.api.live ? site.api.state : site.api.draftState
      const projected = version && state?.forVersion === version.version && decodeStateBlob(state.state)
      if (projected) {
        const doc = new Y.Doc()
        Y.applyUpdate(doc, projected.y)
        site.texts.toHtml(doc) !== version.html && fail('I3', `stored ${version.html} but its state projects ${site.texts.toHtml(doc)}`)
      }
    }
    if (blob) {
      blob.term < lastTerm && fail('I8', `the row's term fell from ${lastTerm} to ${blob.term}`)
      lastTerm = Math.max(lastTerm, blob.term)
    }
    checkWrites()
    for (const name of live().filter(at => site.owner(at)?.acting())) {
      for (const version of site.owner(name)!.versions().filter(({ iri, held }) => !held && [LIVE, site.api.draft?.iri].includes(iri))) {
        const back = wordsOf(site.texts.toHtml(version.doc)).filter(word => deletedFromDraft.has(word) && removedByOp.has(word))
        back.length && fail('I7', `${back.join(', ')} came back into ${name}'s room ${version.room} after the draft holding them was deleted`)
      }
    }
    const present = new Set(wordsOf(storedHtml()))
    const gone = [...outsideWords].filter(word => !present.has(word) && !removedByOp.has(word) && !erased.has(word) && !keepable.has(word) && ![...seen.values()].some(one => one.keeping?.words.includes(word)))
    gone.length && fail('I10', `${gone.join(', ')} written outside but no longer stored (${stored})`)
    for (const one of open()) {
      one.locked && site.clock.now() - one.locked.at > LOCK_EXPIRES_MS + 6000 && fail('I9', `${one.window.id} still locked ${site.clock.now() - one.locked.at} ms after its last renewal`)
      one.joining !== undefined && site.clock.now() - one.joining > HELD_JOIN_MS && fail('I9', `${one.window.id}'s join held ${site.clock.now() - one.joining} ms`)
    }
    const acting = live().filter(name => site.owner(name)?.acting())
    acting.forEach(name => terms.add(site.owner(name)!.term))
    acting.length > 1 && site.clock.now() - restarted > ACTING_MS && fail('one owner', `${acting.join(' and ')} both act as owner`)
    for (const [offset, call] of site.calls.slice(checkedCalls).entries()) {
      const index = checkedCalls + offset
      if (call.request.method === 'GET') {
        continue
      }
      const who = seen.get(call.request.headers.cookie ?? '')
      if (!who || who.window.server !== call.server) {
        fail('I11', `a write went out as ${call.request.headers.cookie} from ${call.server}`)
      }
      else if (who.closed !== undefined && (who.closedCall ?? 0) <= index) {
        who.writesAfterClose++
        ;(who.refused || who.lost || call.at - who.closed > LEAVING_MS || who.writesAfterClose > 1) && fail('I11', `a write went out as ${who.window.id} at ${call.at} after it closed at ${who.closed}`)
      }
    }
    checkedCalls = site.calls.length
  }

  const owners = () => live().map(name => `${name}:${site.owner(name)?.term ?? '-'}${site.owner(name)?.acting() ? '*' : ''}`).join(',')

  async function settle() {
    await wake(true)
    site.api.conflicts = 0
    site.redis.messages.release()
    for (let round = 0; round < 20; round++) {
      const before = site.calls.length
      for (const one of open().filter(({ conflict, joining }) => conflict && joining === undefined)) {
        answer(one)
      }
      round === 2 && open().forEach(one => type(one))
      await site.advance(5000)
      admin()
      windowsTick()
      trace?.(`settle ${round} t=${site.clock.now()} ${lastAct} ${hooked.splice(0).join(';')} owners=${owners()} lease=${await site.lease()} calls=${site.calls.slice(before).map(call => `${call.server}:${call.request.method}:${call.url.replace(/.*\/_api/, '')}:${call.request.headers.cookie ?? ''}:${call.response?.status ?? '-'}`).join(' ')} stored=${site.stored()}`)
      lastAct = ''
      check()
    }
    const missing = [...typed.keys()].filter(word => typed.get(word) !== 'outside' && !everStored.has(word) && !erased.has(word) && !excused.has(word) && !discarded.has(word) && !open().some(one => one.conflict?.words.includes(word)))
    missing.length && trace?.(`END ${open().map(one => `${one.window.id} held=${one.held.join(',')} c=${one.conflict?.words.join(',') ?? '-'} k=${one.keeping?.words.join(',') ?? '-'} L=${!!one.locked} J=${one.joining} html=${one.window.html()}`).join(' | ')}`)
    missing.length && fail('I1', `${missing.join(', ')} typed but never stored (${site.stored()})`)
  }

  for (step = 0; step < steps && broken.length === 0; step++) {
    const before = site.calls.length
    await step1()
    process.env.OWNER_WORLD_OWNER && live().forEach(name => site.owner(name)?.versions().forEach(version => trace?.(`OWNERDOC ${name} ${version.room.slice(-4)} held=${version.held} ${site.texts.toHtml(version.doc)}`)))
    site.calls.slice(before).filter(call => call.request.method === 'PATCH').forEach((call) => {
      const body = call.request.body as { html?: string, state?: string, collaborationStates?: { html: { state: string } } }
      const blob = decodeStateBlob(body.state ?? body.collaborationStates?.html.state)
      trace?.(`WRITE ${call.server} ${call.request.headers.cookie} ${call.request.headers['if-match'] ?? ''} epoch=${blob?.epoch} term=${blob?.term} status=${call.response?.status} html=${body.html ?? '-'}`)
    })
    trace?.(`${step} t=${site.clock.now()} ${lastAct} ${hooked.splice(0).join(';')} owners=${owners()} calls=${site.calls.slice(before).map(call => `${call.server}:${call.request.method}:${call.url.replace(/.*\/_api/, '')}:${call.request.headers.cookie ?? ''}`).join(' ')} wins=${open().map(({ window, locked, conflict }) => `${window.id}${locked ? 'L' : ''}${conflict ? 'C' : ''}=${window.text().replace(/\n+/g, '/')}`).join(' | ')}`)
    check()
  }
  broken.length || await settle()
  return { broken, typed: typed.size, steps: step, owners: [...terms], ops: opCount }
}

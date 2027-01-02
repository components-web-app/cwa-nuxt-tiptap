// A seeded world of three servers, in a mode starting from a row of term 40 whose Redis loses only its term counter every 20 steps while the relays hold on, their windows, the fake API and the fake Redis co-editing one text in its one room through its owner: a chooser picks typing at the end or after any word, erasing, erasures held through a lock, splits, closes, refusals, restores, publishes, deletes of the draft, deletes of the component, Keep mine, Use theirs, outside writes that add, remove or change nothing, mid-op and at a takeover, refresh hints, message delivery and gaps in which a connection to Redis loses what was on its way to it, time, pauses, crashes, Redis restarts and API faults; windows lock, unlock, end their joins and rejoin through the fence as the browser does, check a hello saying an op ran that they never heard the end of as the browser does, naming the IDs of their unsaved words and, while there is room, the one they type under, ending a join the room would not take as the browser does, and the invariants are checked after every step, a rejoin merged with nothing changed never then showing the conflict message for words typed while apart, no window rejoining more than 20 times at one moment, every connected window holding just what its room holds, and its own typing on its way, once everything settled and every write on its way to the API had its answer, a window's writes after it closes allowed once for each of its connections that ended with typing past its base.
import { appendFileSync } from 'node:fs'
import * as Y from 'yjs'
import { decodeBlob } from './signed-blobs'
import { afterHello, afterOp, afterUnheld } from '../../src/runtime/co-editing/after-op'
import { EMPTY, HELLO_MS } from '../../src/runtime/co-editing/fence'
import { COVER_MS, holds, LOCK_EXPIRES_MS } from '../../src/runtime/co-editing/lock'
import { LEASE_MS } from '../../src/runtime/server/owner/lease'
import { namesOf } from '../../src/runtime/server/owner/names'
import { covers, deletedIn, minus, opChangeOf, opsUnheard, rangesOf, union } from '../../src/runtime/co-editing/delete-sets'
import type { DeleteSet, OpChange } from '../../src/runtime/co-editing/delete-sets'
import { ownChanges, writtenUnder } from '../../src/runtime/co-editing/own-changes'
import type { OwnChanges } from '../../src/runtime/co-editing/own-changes'
import { rejoin } from '../../src/runtime/co-editing/rejoin'
import { parseRoom } from '../../src/runtime/co-editing/room-name'
import type { Hello, LockPorts, Seen as OwnerSeen } from '../../src/runtime/co-editing/contracts'
import { decodeMessage } from '../../src/runtime/co-editing/protocol'
import type { Messages } from '../../src/runtime/co-editing/protocol'
import { keepInto, shownLost } from '../../src/runtime/co-editing/keep-onto'
import { copyAt, copyOf as copyWhole } from '../../src/runtime/co-editing/copy'
import { rebase } from '../../src/runtime/co-editing/rebase'
import { seedRandom } from './seeded-random'
import { fits } from './y-peers'
import { createOwnerSite, eraseFrom, LIVE, paragraphs, rowFor, typeInto } from './owner-site'
import type { Call, OwnerSite, Window, WindowEnd } from './owner-site'
import { userOf } from './fake-cwa-api'

const SERVERS = ['a', 'b', 'c']
const LEAVING_MS = 10_000
const ACTING_MS = 10_000
const LOCKED_MS = LOCK_EXPIRES_MS + 10_000
const HELD_JOIN_MS = 65_000
const MOST_REJOINS_AT_ONCE = 20
const WORD = /\bw\d+\b/g
const ERASE = 'erase'
const MERGED = { source: 'merged' }
const PORTS = { held: (words: Y.Doc) => ({ text: '', words }), unlockInput: () => {}, clearUndo: () => {} } as unknown as LockPorts

export interface Broken { invariant: string, step: number, seed: number, detail: string }

type ToWindow = Messages['toWindow']
type Unlock = Extract<ToWindow, { type: 'unlock' }>

interface Seen {
  label: string
  cookie: string
  server: string
  window: Window
  opened: number
  closed?: number
  closedCall?: number
  refused?: boolean
  lost?: boolean
  gone?: boolean
  admin?: boolean
  writesAfterClose: number
  typedEnds: number[]
  gen: number
  built?: { window: Window, own: OwnChanges }
  carried?: { window: Window, own: OwnChanges }
  rejoins?: { at: number, count: number }
  owner?: OwnerSeen
  base?: Uint8Array
  takeOut?: Uint8Array
  inputLocked: boolean
  lockedAt?: number
  lock?: { opId: string, at: number, copy: Y.Doc, window: Window, also: OpChange[], waiting?: { unlock: Unlock, since: number } }
  unchecked: Map<string, { unlock: Unlock, since: number, window: Window }>
  checked: Set<string>
  missed: OpChange[]
  held: string[]
  pending?: { window: Window, hello?: Hello, synced: boolean, deadline?: number, timedOut: boolean, changed: boolean, held: boolean }
  joining?: number
  greeting?: { window: Window }
  conflict?: Shown
  lockCopy?: Y.Doc
  due: Shown[]
  again: Shown[]
  splitWhileRejoining?: Map<string, Set<string> | undefined>
}

interface Shown { words: string[], doc: Y.Doc, lost?: DeleteSet, own?: Uint8Array, held: string[], erased: DeleteSet, gen: number }

interface AdminOp { request: Awaited<ReturnType<OwnerSite['request']>>, opId: string, server: string, kind: 'restore' | 'publish' | 'delete', acted: boolean, finished: boolean, removed?: Set<string> }

const wordsOf = (html: string | null | undefined): string[] => (html ?? '').match(WORD) ?? []

const LETTER = /^[\p{L}\p{M}\p{N}_]+$/u
const SPACE = /\s/
const plainOf = (line: Y.XmlText) => line.toDelta().map((op: { insert: unknown }) => typeof op.insert === 'string' ? op.insert : ' ').join('')
const lineOf = (block: unknown) => block instanceof Y.XmlElement && block.get(0) instanceof Y.XmlText ? block.get(0) as Y.XmlText : undefined

function endsIn(block: unknown, at: number) {
  const line = lineOf(block)
  return [...(line ? plainOf(line) : '').matchAll(/\bw\d+(?= |$)/g)].map(match => ({ block: at, index: match.index + match[0].length }))
}

function swaps(first: string, second: string, run: string, letters: string, opening: boolean) {
  return LETTER.test(letters) && first === second && SPACE.test(opening ? run[0]! : run[run.length - 1]!) && !SPACE.test(opening ? run[run.length - 1]! : run[0]!)
}

function movesAt(want: string, have: string, at: number) {
  const moves: string[] = []
  for (let letters = 1; LETTER.test(have.slice(at, at + letters)) || LETTER.test(want.slice(at, at + letters)); letters++) {
    for (let length = 1; at + letters + length <= want.length; length++) {
      const run = want.slice(at, at + length)
      const right = swaps(have.slice(at + letters, at + letters + length), run, run, have.slice(at, at + letters), true) && want.startsWith(have.slice(at, at + letters), at + length)
      const moved = have.slice(at, at + length)
      const left = swaps(want.slice(at + letters, at + letters + length), moved, moved, want.slice(at, at + letters), false) && have.startsWith(want.slice(at, at + letters), at + length)
      ;(right || left) && moves.push(have.slice(0, at + letters + length) + want.slice(at + letters + length))
    }
  }
  return moves
}

function keptAsExpected(have: string, want: string): boolean {
  let at = 0
  while (at < want.length && want[at] === have[at]) {
    at++
  }
  return want === have || (want.length === have.length && movesAt(want, have, at).some(next => keptAsExpected(have, next)))
}

const keptOf = (one: Seen) => [...one.due, ...one.again].flatMap(({ words }) => words)

function copyOf(doc: Y.Doc) {
  const copy = new Y.Doc({ gc: false })
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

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

const TERM_RESET_EVERY = 20
const TERM_RESET_ROW = 40

export async function runOwnerWorld(seed: number, steps = 120, { ops = true, versions = true, termResets = false } = {}) {
  seedRandom(seed)
  const choose = chooser(seed)
  const hooked: string[] = []
  let unlockedAt = -Infinity
  let ownerLoadedCall = 0
  const stalledOwners = new Set<string>()
  const stalledWords = new Set<string>()
  let unreachableOwnerAt = -Infinity
  const everStored = new Set<string>()
  const ownerWrites: string[] = []
  const running = new Map<string, Set<string>>()
  const aborted = new Set<string>()
  const site: OwnerSite = await createOwnerSite({
    servers: SERVERS,
    publishable: versions,
    ...(termResets && { state: rowFor(['Start'], { term: TERM_RESET_ROW }) }),
    saved: (html) => {
      wordsOf(html).forEach(word => everStored.add(word))
      ownerWrites.push(html)
      landedAfterGivenUp(html)
    },
    hooks: server => ({
      log: (event, fields) => {
        const op = String(fields?.op ?? '')
        if (event === 'lock') {
          running.set(server, new Set([...running.get(server) ?? [], op]))
          fields?.kind === 'outside' && leaversMeetOutside()
        }
        if (event === 'unlock') {
          running.get(server)?.delete(op)
          unlockedAt = site.clock.now()
        }
        event === 'abort' && aborted.add(op)
        process.env.OWNER_WORLD_OWNER && hooked.push(`${server} ${event} ${JSON.stringify(fields)}`)
      },
      stoodDown: () => running.delete(server),
      released: () => running.delete(server),
    }),
  })
  const broken: Broken[] = []
  const seen = new Map<string, Seen>()
  const typed = new Map<string, string>()
  const erased = new Set<string>()
  const moved = new Map<string, Set<string>>()
  const erasedBy = new Map<string, Set<string>>()
  const excused = new Set<string>()
  const discarded = new Set<string>()
  const removedByOp = new Set<string>()
  const deletedFromDraft = new Set<string>()
  const undecided = new Set<string>()
  const outsideWords = new Set<string>()
  const crashed = new Set<string>()
  const paused = new Map<string, number>()
  const terms = new Set<number>()
  const owns = new WeakMap<Window, OwnChanges>()
  const named = new WeakMap<Window, number[]>()
  const admins: AdminOp[] = []
  const adminsOk = new Set<string>()
  const storedHistory: string[] = []
  let words = 0
  let opCount = 0
  let step = 0
  let lastTerm = 0
  let checkedCalls = 0
  let checkedWrites = 0
  let restarted = -Infinity
  let ownerStalled = false
  let gapAt = -Infinity
  const changers = new Set<string>()
  let checkedSigned = 0
  let claimsReported = 0
  const takenOutHow = new Map<string, { at: number, apart: boolean }>()
  let lastAct = ''
  let heldSince: number | undefined
  let goneAt: number | undefined
  let goneStored: string | null = null
  const unshown: { iri: string, words: string[], server: string, term: number, folding?: Set<string> }[] = []
  const discardBack = new Set<string>()
  const keptTwice = new Set<string>()
  const lateBack = new Set<string>()
  const late = new Map<Call, { landsAt: number, removed: Set<string> }>()
  const gapCut = new Map<string, number>()
  const gapBack = new Set<string>()
  const histories = new Map<number, Y.Doc>()
  const pendingRows = new Set<string>()
  const versionHashes = new Map<string, string>()
  const greeted = new WeakSet<Window>()
  const quietlyMerged = new WeakSet<Window>()
  const watchedRooms = new WeakSet<Y.Doc>()

  const trace = process.env.OWNER_WORLD_TRACE ? (line: string) => appendFileSync(process.env.OWNER_WORLD_TRACE!, `${line}\n`) : undefined
  const fail = (invariant: string, detail: string) => broken.push({ invariant, step, seed, detail })
  const live = () => SERVERS.filter(name => !crashed.has(name))
  const open = () => [...seen.values()].filter(({ closed, lost, admin, gone }) => closed === undefined && !lost && !admin && !gone)
  const movable = () => open().filter(({ server }) => !paused.has(server))
  const stored = () => goneAt === undefined ? site.stored() : goneStored
  const draft = () => goneAt === undefined ? site.api.draft : undefined
  const storedHtml = () => `${stored() ?? ''}${draft()?.html ?? ''}`
  const opRunning = () => live().some(name => (running.get(name)?.size ?? 0) > 0)
  const note = (html: string | null | undefined) => {
    wordsOf(html).forEach(word => everStored.add(word))
    html && !storedHistory.includes(html) && storedHistory.push(html)
  }
  const docOf = (one: Seen) => one.built?.window.doc
  const htmlOf = (doc: Y.Doc | undefined) => doc ? site.texts.toHtml(doc) : null
  const unsavedOf = (one: Seen, html: string | null | undefined) => wordsOf(html).filter(word => typed.get(word) === one.cookie && !everStored.has(word) && !erased.has(word))
  const connected = (one: Seen) => !!one.built && one.built.window === one.window && !one.pending && !one.window.closed

  function typedPastBase(one: Seen, window: Window) {
    const base = Y.decodeSnapshot(one.base ?? EMPTY)
    const past = (doc: Y.Doc | undefined, client: number) => !!doc && Y.getState(doc.store, client) > (base.sv.get(client) ?? 0)
    return !!owns.get(window)?.pastBase(one.base ?? EMPTY) || (named.get(window) ?? []).some(client => past(window.doc, client) || past(docOf(one), client))
  }

  function wordsNotShownSavedGoWhenTheyLeave(one: Seen) {
    ;[...typed].forEach(([word, cookie]) => cookie === one.cookie && !everStored.has(word) && excused.add(word))
  }

  function leaversMeetOutside() {
    ;[...seen.values()].filter(({ closed, admin }) => !admin && closed !== undefined && site.clock.now() - closed <= LEAVING_MS).forEach(wordsNotShownSavedGoWhenTheyLeave)
  }

  site.redis.messages.hold()
  note(site.stored())

  function wire(one: Seen, window: Window) {
    let why: WindowEnd | undefined
    Object.defineProperty(window, 'closed', {
      get: () => why,
      set(next: WindowEnd | undefined) {
        const first = why === undefined
        why = next
        first && next && queueMicrotask(() => ended(one, window, next))
      },
    })
    owns.set(window, ownChanges(window.doc, () => false))
    const close = window.close
    let closed = false
    window.close = () => {
      closed || (typedPastBase(one, window) && one.typedEnds.push(site.clock.now()))
      closed = true
      close()
    }
    window.heard = message => heard(one, window, message)
    one.window = window
    one.joining = site.clock.now()
    window.joined.then(({ lineage }) => lineage === undefined && !window.closed && synced(one, window))
  }

  async function join(one: Seen, wasLocked = false) {
    const held = wasLocked || one.pending?.held === true
    one.pending = undefined
    const ids = one.built ? writtenUnder(one.built.own, one.built.window.doc, one.base) : []
    const window = await site.open(one.server, one.cookie, {
      gen: one.gen,
      ids,
      prepare: (made) => {
        named.set(made, ids)
        wire(one, made)
        one.pending = one.built ? { window: made, synced: false, timedOut: false, changed: false, held } : undefined
      },
    })
    one.closed !== undefined && window.close()
    return window
  }

  function rejoinAfter(one: Seen) {
    if (one.closed !== undefined || one.lost || one.refused || one.gone || crashed.has(one.server)) {
      return
    }
    if (goneAt !== undefined) {
      componentGone(one)
      return
    }
    const at = site.clock.now()
    const rejoins = one.rejoins = { at, count: one.rejoins?.at === at ? one.rejoins.count + 1 : 1 }
    if (rejoins.count > MOST_REJOINS_AT_ONCE) {
      rejoins.count === MOST_REJOINS_AT_ONCE + 1 && fail('rejoin', `${one.label} rejoined ${MOST_REJOINS_AT_ONCE} times at one moment, each join closed at once:${lastAct.slice(-300)}`)
      return
    }
    lastAct += ` REJOIN ${one.label}${one.inputLocked ? ' locked' : ''}`
    join(one, one.inputLocked).catch(error => fail('model', `${one.label} could not rejoin: ${error}`))
  }

  function missedOn(one: Seen, window: Window) {
    one.lock?.window === window && one.missed.push(...one.lock.also)
    ;[...one.unchecked].filter(([, waiting]) => waiting.window === window).forEach(([opId, waiting]) => {
      one.missed.push(opChangeOf(waiting.unlock))
      one.unchecked.delete(opId)
    })
  }

  function endJoin(one: Seen, window: Window, why: string) {
    missedOn(one, window)
    one.lock?.window === window && window === one.built?.window && (one.lockCopy = one.lock.copy)
    one.lock?.window === window && (one.lock = undefined)
    lastAct += ` END ${window.id} ${why}`
    window.close()
    window === one.window && rejoinAfter(one)
  }

  function componentGone(one: Seen) {
    one.gone = true
    one.closed = site.clock.now()
    one.closedCall = site.calls.length
    wordsNotShownSavedGoWhenTheyLeave(one)
    ;[...one.held, ...one.conflict?.words ?? [], ...keptOf(one)].forEach(word => everStored.has(word) || excused.add(word))
  }

  function ended(one: Seen, window: Window, why: WindowEnd) {
    trace?.(`CLOSED ${window.id} ${why}${window === one.window ? '' : ' old'}`)
    missedOn(one, window)
    one.lock?.window === window && window === one.built?.window && (one.lockCopy = one.lock.copy)
    one.lock?.window === window && (one.lock = undefined)
    why === 'redis' && wordsOf(htmlOf(window.doc)).filter(word => ownWord(one, word)).forEach(word => gapCut.set(word, site.clock.now()))
    window.close()
    if (window !== one.window || one.closed !== undefined || one.lost) {
      return
    }
    if (why === 'gone') {
      componentGone(one)
      return
    }
    if (why === 'refused') {
      one.refused = true
      refusedMoves(one)
      one.closed = site.clock.now()
      one.closedCall = site.calls.length
      wordsNotShownSavedGoWhenTheyLeave(one)
      return
    }
    if (why === 'unapplied') {
      unapplied(one, window)
      return
    }
    rejoinAfter(one)
  }

  function unapplied(one: Seen, window: Window) {
    const built = one.built
    const shown = !!built?.own.pastBase(one.base ?? EMPTY)
    shown && quietlyMerged.has(window) && fail('rejoin', `${one.label} rejoined by merge with nothing changed, then its own words typed while apart were not taken and shown in the conflict message: ${htmlOf(built!.window.doc)}`)
    shown && showConflict(one, built!.window.doc, [], shownLost(built!.window.doc, Y.createDeleteSet()).lost)
    one.carried = built ?? one.carried
    one.built = undefined
    one.pending = undefined
    rejoinAfter(one)
  }

  function synced(one: Seen, window: Window) {
    if (window !== one.window || one.closed !== undefined) {
      return
    }
    window.send({ type: 'hello', ...(one.owner && { after: one.owner.ops }) })
    const pending = one.pending?.window === window ? one.pending : undefined
    if (pending && one.built?.own.any()) {
      pending.synced = true
      pending.deadline = site.clock.now() + HELLO_MS
      decide(one)
      return
    }
    one.pending = undefined
    build(one, window)
    one.lock?.window === window || release(one, true)
  }

  function build(one: Seen, window: Window) {
    const before = one.built ?? one.carried
    if (before && before.window !== window) {
      owns.get(window)!.adopt(before.own)
      before.own.stop()
    }
    one.carried = undefined
    one.built = { window, own: owns.get(window)! }
    one.lockCopy = undefined
    if (greeted.has(window)) {
      one.greeting = undefined
      one.joining = undefined
      return
    }
    one.greeting = { window }
    one.inputLocked = true
  }

  function greet(one: Seen, window: Window) {
    greeted.add(window)
    if (one.greeting?.window !== window) {
      return
    }
    one.greeting = undefined
    one.joining = undefined
    one.lock?.window === window || release(one, true)
  }

  function release(one: Seen, replay: boolean) {
    if (!one.inputLocked) {
      return
    }
    one.lockedAt = undefined
    if (one.greeting && replay) {
      return
    }
    one.inputLocked = !!one.greeting
    keepDue(one)
    const held = one.held.splice(0)
    replay ? held.forEach(key => press(docOf(one)!, key)) : trace?.(`DROPPED ${one.label} ${held.join(',')}`)
  }

  function saw(one: Seen, unlock: Unlock, checked = false) {
    one.owner &&= { ...one.owner, ops: unlock.ops }
    one.takeOut = unlock.takeOut
    one.missed.push(opChangeOf(unlock))
    checked && (one.base = unlock.base)
  }

  function ownerSaid(one: Seen, hello: Hello, window: Window, check = true) {
    const shown = check && one.built?.window.room === window.room ? afterHello({ doc: one.built.window.doc, own: one.built.own, seen: one.owner, base: one.base, hello, ports: PORTS }) : undefined
    shown && showConflict(one, shown.words, [], shown.lost)
    one.owner = { gen: hello.gen, ops: one.owner?.gen === hello.gen ? Math.max(one.owner.ops, hello.ops) : hello.ops }
    one.base = hello.base
  }

  const ownWord = (one: Seen, word: string) => moved.has(word) ? [...moved.get(word)!].at(-1) === one.label : typed.get(word) === one.cookie
  const unsavedMine = (one: Seen, word: string) => ownWord(one, word) && !everStored.has(word)

  function lostSilently(one: Seen, before: Y.Doc, after: Y.Doc, at: string) {
    const kept = new Set([...wordsOf(htmlOf(after)), ...one.conflict?.words ?? [], ...keptOf(one)])
    const lost = wordsOf(htmlOf(before)).filter(word => unsavedMine(one, word) && !erased.has(word) && !kept.has(word) && !stalledWords.has(word))
    lost.length && fail('conflict', `${one.label} ${at} without the conflict message, losing ${lost.join(', ')} never saved: ${htmlOf(before)} became ${htmlOf(after)}`)
  }

  function htmlAt(window: Window, snapshot: Y.Snapshot) {
    const whole = new Y.Doc({ gc: false })
    Y.applyUpdate(whole, Y.encodeStateAsUpdate(window.doc))
    const at = Y.createDocFromSnapshot(whole, snapshot)
    const html = htmlOf(at)
    whole.destroy()
    at.destroy()
    return html
  }

  function ownItems(window: Window, copy: Y.Doc) {
    return [...owns.get(window)!.clients].flatMap(client => (copy.store.clients.get(client) ?? []).filter((struct): struct is Y.Item => struct instanceof Y.Item && !struct.deleted))
  }

  const wordsIn = (item: Y.Item) => item.content instanceof Y.ContentString ? item.content.str.match(WORD) ?? [] : []
  const ahead = (item: Y.Item, sv: Map<number, number>) => item.id.clock + item.length > (sv.get(item.id.client) ?? 0)

  function savedAfterFailure(one: Seen, copy: Y.Doc, window: Window, unlock: Unlock) {
    const { clients } = owns.get(window)!
    const room = Y.decodeStateVector(unlock.sv)
    const saved = Y.decodeSnapshot(unlock.base).sv
    const removed = Y.decodeUpdate(unlock.edit).ds
    const items = ownItems(window, copy)
    const unsent = items.filter(item => ahead(item, room))
    const gone = items.filter(item => ahead(item, saved) && deletedIn(item, removed))
    const words = [...unsent, ...gone].flatMap(wordsIn)
    const above = [...clients].some(client => Y.getState(copy.store, client) > (room.get(client) ?? 0))
    return (above || gone.length > 0) && words.filter(word => ownWord(one, word)).every(word => everStored.has(word)) && (crashed.size > 0 || restarted > -Infinity || ownerStalled)
  }

  function shownForNothing(one: Seen, copy: Y.Doc, window: Window, unlock: Unlock) {
    const saved = Y.decodeSnapshot(unlock.base).sv
    const room = Y.decodeStateVector(unlock.sv)
    const removed = Y.decodeUpdate(unlock.edit).ds
    const written = (item: Y.Item) => item.content instanceof Y.ContentString && /\S/.test(item.content.str)
    ownItems(window, copy).some(item => written(item) && ahead(item, saved) && (ahead(item, room) || deletedIn(item, removed))) || savedAfterFailure(one, copy, window, unlock) || fail('popover', `${one.label} was shown the conflict message at ${unlock.opId} with nothing it typed and its last save lacks gone: ${htmlOf(copy)} became ${htmlAt(window, Y.createSnapshot(Y.decodeUpdate(unlock.edit).ds, room))}`)
  }

  function showConflict(one: Seen, doc: Y.Doc, held: string[], lost?: DeleteSet, own?: Uint8Array) {
    const before = Y.snapshot(doc).ds
    held.forEach(key => press(doc, key))
    const shown = { words: wordsOf(htmlOf(doc)), doc, lost, own, held, erased: minus(Y.snapshot(doc).ds, before), gen: parseRoom((one.built ?? one.carried)?.window.room ?? one.window.room)?.gen ?? 0 }
    one.conflict ? one.again.push(shown) : one.conflict = shown
    lastAct += ` CONFLICT ${one.label}${lost ? '' : ' keepless'} [${shown.words.join(',')}]`
  }

  function decide(one: Seen) {
    const pending = one.pending
    if (!pending || !pending.synced || (!pending.hello && !pending.timedOut) || one.lock?.window === pending.window || !one.built) {
      return
    }
    one.pending = undefined
    const { window, hello, held } = pending
    const own = one.built.own
    const last = held ? copyOf(one.lockCopy ?? one.built.window.doc) : one.built.window.doc
    const lineageKept = !one.owner || !hello || one.owner.gen === hello.gen
    const unheard = hello && one.owner && lineageKept && hello.ops > one.owner.ops ? opsUnheard(last, window.doc, hello.ran ?? [], one.owner.ops, hello.ops) : []
    const lost = own.lostBy([...one.missed, ...unheard ?? []], last)
    const erased = hello && unheard ? Y.createDeleteSet() : minus(own.lostIn(window.doc, last), lost)
    const placed = shownLost(one.missed.length ? own.beforeOp(one.missed, last) : last, union([lost, erased]))
    const old = placed.words
    const decided = rejoin({ old, own, seen: one.owner, base: one.base, fresh: window.doc, hello, changed: pending.changed, takeOut: one.takeOut, ops: one.missed, textOf: doc => site.texts.toHtml(doc) ?? '' })
    const based = decided.kind === 'conflict' && lineageKept && !rangesOf(erased).size && placed.lost ? rebase({ last, fresh: window.doc, own }) : undefined
    one.missed = []
    decided.kind === 'merge' && quietlyMerged.add(window)
    decided.kind === 'merge' && Y.applyUpdate(window.doc, decided.update, MERGED)
    lastAct += ` DECIDED ${one.label} ${decided.kind}`
    decided.kind === 'conflict' || (one.splitWhileRejoining = undefined)
    decided.kind === 'conflict' && own.shownIn(window.doc, old)
    build(one, window)
    const keeps = based && !based.unplaced && (rangesOf(placed.lost!).size || based.own || held)
    decided.kind === 'conflict' ? showConflict(one, old, held ? one.held.splice(0) : [], keeps ? placed.lost : undefined, keeps ? based.own : undefined) : lostSilently(one, old, window.doc, `rejoined by ${decided.kind}`)
    hello && ownerSaid(one, hello, window, false)
    release(one, decided.kind !== 'conflict')
  }

  function heard(one: Seen, window: Window, message: ToWindow) {
    trace?.(`HEARD ${window.id}${window === one.window ? '' : ' old'}${one.conflict ? ' C' : ''}${one.due.length ? ' K' : ''} ${message.type} ${'opId' in message ? message.opId : ''}`)
    if (window !== one.window || one.closed !== undefined || one.lost || one.gone) {
      return
    }
    switch (message.type) {
      case 'lock':
        one.lockedAt = site.clock.now()
        one.inputLocked = true
        return locked(one, window, message.opId)
      case 'unlock':
        ;(message.opId.startsWith('outside ') || adminsOk.has(message.opId)) && !aborted.has(message.opId) && !message.notice && fail('notice', `${one.label} was unlocked from ${message.opId} with no notice`)
        return unlocked(one, window, message)
      case 'hello':
        if (one.pending?.window === window) {
          one.pending.hello = message
          greeted.add(window)
          return decide(one)
        }
        ownerSaid(one, message, window)
        return greet(one, window)
      case 'lineage':
        one.gen = Math.max(one.gen, message.gen)
        return
      case 'saved':
        one.pending?.window === window || (one.base = message.base)
    }
  }

  function locked(one: Seen, window: Window, opId: string) {
    const lock = one.lock
    if (lock?.window === window && lock.opId === opId) {
      lock.at = site.clock.now()
      return
    }
    if (lock?.window === window && lock.waiting) {
      saw(one, lock.waiting.unlock)
      endJoin(one, window, 'uncovered')
      return
    }
    const folded = [...one.unchecked].filter(([, waiting]) => waiting.window === window).reduce<OpChange[]>((all, [key, waiting]) => {
      one.unchecked.delete(key)
      return [...all, opChangeOf(waiting.unlock)]
    }, lock?.window === window ? lock.also : [])
    one.lock = { opId, at: site.clock.now(), copy: lock?.window === window ? lock.copy : copyOf(window.doc), window, also: folded }
    queueMicrotask(() => window.closed || window.send({ type: 'locked', opId, sv: Y.encodeStateVector(window.doc), seen: Y.encodeSnapshot(Y.snapshot(window.doc)) }))
  }

  function unlocked(one: Seen, window: Window, unlock: Unlock) {
    const lock = one.lock
    if (lock?.window !== window || lock.opId !== unlock.opId) {
      return unheld(one, window, unlock)
    }
    holds(window.doc, unlock.sv, unlock.edit) ? finish(one, window, unlock) : lock.waiting = { unlock, since: site.clock.now() }
  }

  function unheld(one: Seen, window: Window, unlock: Unlock) {
    if (one.checked.has(unlock.opId) || one.unchecked.has(unlock.opId)) {
      return
    }
    one.checked.add(unlock.opId)
    if (one.lock?.window === window) {
      one.lock.also.push(opChangeOf(unlock))
      return
    }
    holds(window.doc, unlock.sv, unlock.edit) ? checkUnheld(one, window, unlock) : one.unchecked.set(unlock.opId, { unlock, since: site.clock.now(), window })
  }

  function checkUnheld(one: Seen, window: Window, unlock: Unlock) {
    one.unchecked.delete(unlock.opId)
    lastAct += ` UNHELD ${one.label} ${unlock.opId}`
    one.owner &&= { ...one.owner, ops: Math.max(one.owner.ops, unlock.ops) }
    if (one.pending?.window === window) {
      one.pending.changed ||= unlock.changed
      one.missed.push(opChangeOf(unlock))
      decide(one)
      return
    }
    if (one.built?.window !== window) {
      return
    }
    const copy = copyOf(window.doc)
    const own = owns.get(window)!
    const shown = afterUnheld({ copy, own, changed: unlock.changed, edit: unlock.edit, base: unlock.base, prior: unlock.prior, takeOut: unlock.takeOut, ports: PORTS })
    if (shown) {
      shownForNothing(one, shown.words, window, unlock)
      showConflict(one, shown.words, [], shown.lost)
    }
    else {
      lostSilently(one, own.beforeOp([opChangeOf(unlock)], copy), window.doc, `was unlocked from ${unlock.opId} it never locked`)
    }
  }

  function finish(one: Seen, window: Window, unlock: Unlock) {
    const { copy, also } = one.lock!
    one.lock = undefined
    one.checked.add(unlock.opId)
    saw(one, unlock)
    if (one.pending?.window === window) {
      one.missed.push(...also)
      one.pending.changed = true
      one.pending.held = true
      one.pending.hello &&= { ...one.pending.hello, base: unlock.base }
      decide(one)
      return
    }
    one.base = unlock.base
    one.inputLocked = !!one.greeting
    one.lockedAt = undefined
    const own = owns.get(window)!
    const shown = afterOp({ copy, own, changed: unlock.changed, sv: unlock.sv, edit: unlock.edit, base: unlock.base, prior: unlock.prior, takeOut: unlock.takeOut, also, ports: PORTS })
    one.missed = []
    keepDue(one)
    const held = shown || !one.greeting ? one.held.splice(0) : []
    if (shown) {
      shownForNothing(one, shown.words, window, unlock)
      showConflict(one, shown.words, held, shown.lost)
    }
    else {
      lostSilently(one, own.beforeOp([...also, opChangeOf(unlock)], copy), window.doc, `was unlocked from ${unlock.opId}`)
      held.forEach(key => press(docOf(one) ?? window.doc, key))
    }
  }

  function keepDue(one: Seen) {
    const built = one.built
    if (!one.due.length || !built || built.window !== one.window || one.inputLocked || one.greeting || one.pending || one.lock?.window === built.window) {
      return
    }
    one.due.splice(0).forEach(due => keepOne(one, built, due))
  }

  function keepOne(one: Seen, built: NonNullable<Seen['built']>, due: Shown) {
    const live = built.window.doc
    const before = wordsOf(htmlOf(live))
    const typing = [...named.get(built.window) ?? [], live.clientID]
    const room = copyWhole(live, ...due.own ? [due.own] : [])
    const merged = copyWhole(room, Y.encodeStateAsUpdate(due.doc, Y.encodeStateVector(room)))
    const expected = due.lost && htmlOf(copyAt(merged, Y.createSnapshot(union([minus(Y.snapshot(room).ds, due.lost), due.erased]), Y.snapshot(merged).sv)))
    const shownBefore = shownText(room)
    const kept = !!due.lost && due.gen === parseRoom(built.window.room)?.gen && keepInto(live, { words: due.doc, lost: due.lost, erased: due.erased, ...due.own && { own: due.own } }, { fits, named: new Set(typing) })
    lastAct += ` KEPT ${one.label} ${kept ? htmlOf(live) : 'keepless'}`
    if (!kept) {
      one.again.unshift({ ...due, lost: undefined })
      one.conflict ||= one.again.shift()
      return
    }
    const after = wordsOf(htmlOf(live))
    const back = after.filter(word => !before.includes(word))
    const countIn = (words: string[], word: string) => words.filter(each => each === word).length
    after.forEach(word => countIn(after, word) > countIn(before, word) && before.includes(word) && moved.get(word)?.has(one.label) && keptTwice.add(word))
    const erasedNow = Y.snapshot(live).ds
    const retyped = shownBefore.filter(id => Y.isDeleted(erasedNow, id) && !Y.isDeleted(due.erased, id))
    !keptAsExpected(htmlOf(live) ?? '', expected ?? '') && fail('keep', `${one.label}'s Keep mine gave ${htmlOf(live)}, not the text with its lost words back, ${expected}`)
    retyped.length && fail('keep', `${one.label}'s Keep mine took out ${retyped.length} items the text showed: ${htmlOf(live)}`)
    back.forEach(word => (removedByOp.delete(word), undecided.delete(word), deletedFromDraft.delete(word), discarded.delete(word)))
    due.words.forEach(word => everStored.has(word) || after.includes(word) || discarded.add(word))
  }

  function shownText(doc: Y.Doc) {
    return [...doc.store.clients.values()].flat().filter((struct): struct is Y.Item => struct instanceof Y.Item && !struct.deleted && struct.content instanceof Y.ContentString).map(item => item.id)
  }

  async function openWindow(at: string) {
    const cookie = `cookie-${seen.size + 1}`
    const one: Seen = { label: '', cookie, server: at, window: undefined as unknown as Window, opened: site.clock.now(), writesAfterClose: 0, typedEnds: [], gen: site.gen(), inputLocked: false, held: [], again: [], due: [], unchecked: new Map(), checked: new Set(), missed: [] }
    seen.set(cookie, one)
    await join(one)
    one.label = one.window.id
    lastAct += ` OPEN ${one.label}`
    return one
  }

  const anchor = await openWindow('a')

  function type(one: Seen) {
    if (one.conflict || (one.due.length && !one.inputLocked) || !one.built) {
      return
    }
    const word = `w${++words}`
    typed.set(word, one.cookie)
    changers.add(userOf(one.cookie))
    stalledOwners.has(one.server) && stalledWords.add(word)
    lastAct += ` TYPE ${word}@${one.label}${one.inputLocked ? ' held' : connected(one) ? '' : ' apart'}`
    one.inputLocked ? one.held.push(word) : press(docOf(one)!, word)
  }

  function press(doc: Y.Doc, key: string) {
    if (key === ERASE) {
      const line = lineOf(paragraphs(doc).get(paragraphs(doc).length - 1))
      const last = line && plainOf(line).match(/ w\d+$/)?.[0]
      last && erased.add(last.trim())
      last && eraseFrom(doc, last.length)
      return
    }
    const ends = paragraphs(doc).toArray().flatMap(endsIn)
    const after = ends.length && choose.chance(0.3) ? choose.pick(ends) : undefined
    lastAct += after ? ` @${after.block}:${after.index}` : ''
    typeInto(doc, key, after)
  }

  function erase(one: Seen) {
    if (one.inputLocked && !one.conflict && one.built) {
      lastAct += ` ERASE held@${one.label}`
      changers.add(userOf(one.cookie))
      one.held.push(ERASE)
      return
    }
    if (one.inputLocked || one.conflict || one.due.length || !one.built) {
      return
    }
    const window = one.built.window
    const before = new Set(wordsOf(window.html()))
    const last = window.text().match(/ w\d+$/)?.[0]
    if (!last) {
      return
    }
    lastAct += ` ERASE${last}@${one.label}`
    const apart = !connected(one)
    changers.add(userOf(one.cookie))
    window.erase(last.length)
    const after = new Set(wordsOf(window.html()))
    ;[...before].filter(word => !after.has(word)).forEach((word) => {
      erased.add(word)
      erasedBy.set(word, new Set([...erasedBy.get(word) ?? [], one.label]))
      takenOutHow.set(`${word} ${one.label}`, { at: site.clock.now(), apart })
    })
  }

  function movedBy(word: string, one: Seen) {
    moved.set(word, new Set([...[...moved.get(word) ?? []].filter(label => label !== one.label), one.label]))
  }

  function refusedMoves(one: Seen) {
    const unheard = (word: string, label: string) => {
      const other = [...seen.values()].find(each => each.label === label)
      const how = takenOutHow.get(`${word} ${label}`)
      return !other || !how || other.refused || other.lost || how.apart || gapAt >= how.at || crashed.size > 0
    }
    const others = (word: string, labels?: Set<string>) => [...labels ?? []].some(label => label !== one.label && unheard(word, label))
    erasedBy.forEach((by, word) => by.has(one.label) && (others(word, moved.get(word)) || others(word, by)) && movedBy(word, one))
  }

  function split(one: Seen) {
    if (one.inputLocked || one.conflict || one.due.length || !one.built) {
      return
    }
    const window = one.built.window
    const html = window.html() ?? ''
    const at = html.lastIndexOf(' w')
    if (at <= 0) {
      return
    }
    const word = wordsOf(html.slice(at))[0]!
    takenOutHow.set(`${word} ${one.label}`, { at: site.clock.now(), apart: !connected(one) })
    changers.add(userOf(one.cookie))
    one.pending && !one.splitWhileRejoining?.has(word) && (one.splitWhileRejoining ??= new Map()).set(word, moved.get(word) && new Set(moved.get(word)))
    movedBy(word, one)
    lastAct += ` SPLIT ${word}@${one.label}`
    site.texts.replace(window.doc, `${html.slice(0, at)}</p><p>${html.slice(at + 1)}`)
  }

  const awake = () => site.redis.messages.waiting.filter(({ to }) => !paused.has(to.split(':')[0]!) && !paused.has(to.replace('rooms:', '')))

  function deliver() {
    const waiting = awake()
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

  function gap() {
    const waiting = awake()
    if (!waiting.length) {
      return
    }
    const { to } = choose.pick(waiting)
    lastAct += ` GAP ${to}`
    gapAt = site.clock.now()
    const [server, channel] = to.split(':')
    channel === 'subscriber' && site.owner(server!)?.room() && site.redis.messages.waiting.filter(held => held.to === to).map(held => decodeMessage('op', held.message)).forEach(message => message?.type === 'left' && [...seen.values()].filter(one => one.window.id === message.conn && one.closed !== undefined).forEach(one => unsavedOf(one, htmlOf(docOf(one))).forEach(word => excused.add(word))))
    site.redis.disconnect(name => name === to)
    site.redis.reconnect(name => name === to)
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
      const landsAt = choose.between(1, 30) * 1000
      site.fault(call => writes(call) && !!late.set(call, { landsAt, removed: new Set(removedByOp) }), { delay: 20_000, landsAt })
    }
  }

  async function crash() {
    const victim = choose.pick(live().filter(name => name !== 'a'))
    if (!victim || live().length < 2 || goneAt !== undefined) {
      return
    }
    const gen = site.gen()
    const elsewhere = new Set(live().filter(name => name !== victim).flatMap(name => [...site.server(name).rooms.docs].filter(([room]) => parseRoom(room)?.gen === gen).flatMap(([, doc]) => wordsOf(site.texts.toHtml(doc)))))
    everStored.forEach(word => elsewhere.add(word))
    const holding = heldSince !== undefined
    open().filter(({ server }) => server === victim).forEach((one) => {
      one.lost = true
      one.closed = site.clock.now()
      one.closedCall = site.calls.length
      const ownUnsaved = (word: string) => typed.get(word) === one.cookie && !everStored.has(word)
      ;[...wordsOf(htmlOf(docOf(one))), ...one.held, ...one.conflict?.words ?? [], ...keptOf(one)].forEach(word => (!holding && elsewhere.has(word) && !ownUnsaved(word)) || excused.add(word))
    })
    ;[...seen.values()].filter(({ server, closed, lost, admin }) => server === victim && !lost && !admin && closed !== undefined && site.clock.now() - closed < LEAVING_MS).forEach((one) => {
      wordsOf(htmlOf(docOf(one))).filter(word => typed.get(word) === one.cookie && !elsewhere.has(word)).forEach(word => excused.add(word))
    })
    crashed.add(victim)
    running.delete(victim)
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
    const until = site.clock.now() + choose.between(11, 20) * 1000
    paused.set(victim, until)
    lastAct += ` PAUSE ${victim}`
    if (until - site.clock.now() >= LEASE_MS && site.owner(victim)?.acting() && site.owner(victim)?.room()) {
      stalledOwners.add(victim)
      ownerStalled = true
      open().filter(({ server }) => server === victim).forEach(one => unsavedOf(one, htmlOf(docOf(one))).forEach(word => stalledWords.add(word)))
    }
    site.clock.pause(victim)
    open().filter(({ server }) => server === victim).forEach(({ window }) => window.offline())
  }

  async function wake(all = false) {
    for (const [name, until] of [...paused]) {
      if (all || site.clock.now() >= until) {
        paused.delete(name)
        stalledOwners.delete(name)
        open().filter(({ server }) => server === name).forEach(({ window }) => window.online())
        open().filter(one => one.server === name && one.lockedAt !== undefined).forEach(one => one.lockedAt = site.clock.now())
        await site.clock.resume(name)
      }
    }
  }

  function close(one: Seen, refuse = false) {
    one.closed = site.clock.now()
    one.closedCall = site.calls.length
    lastAct += ` ${refuse ? 'REFUSE' : 'CLOSE'} ${one.label}`
    ;[...one.held, ...one.conflict?.words ?? [], ...keptOf(one)].forEach(word => everStored.has(word) || excused.add(word))
    connected(one) || unsavedOf(one, htmlOf(docOf(one))).forEach(word => excused.add(word))
    const noOwnerToSave = !live().some(name => !paused.has(name) && site.owner(name)?.acting() && site.owner(name)?.room()?.name === one.window.room)
    const onOlderGen = goneAt === undefined && (parseRoom(one.window.room)?.gen ?? 0) < site.gen()
    ;(heldSince !== undefined || one.lock !== undefined || noOwnerToSave || onOlderGen || goneAt !== undefined) && wordsNotShownSavedGoWhenTheyLeave(one)
    if (refuse) {
      one.refused = true
      refusedMoves(one)
      wordsNotShownSavedGoWhenTheyLeave(one)
      one.window.refuse()
      return
    }
    one.window.close()
  }

  async function startAdmin() {
    const at = choose.pick(live().filter(name => !paused.has(name)))
    if (!at || goneAt !== undefined || admins.some(({ finished }) => !finished)) {
      return
    }
    const target = site.api.draft?.iri
    const kind = target ? choose.pick(['restore', 'publish', 'publish', 'delete'] as const) : 'restore'
    const opId = `${kind}-${++opCount}`
    const request = await site.request(at, `admin-${opCount}`)
    seen.set(request.cookie, { label: request.id, cookie: request.cookie, server: at, window: { server: at, cookie: request.cookie } as Window, opened: site.clock.now(), writesAfterClose: 0, typedEnds: [], gen: 0, inputLocked: false, held: [], again: [], due: [], unchecked: new Map(), checked: new Set(), missed: [], admin: true })
    request.send({ type: 'start', opId, op: { kind, iri: LIVE, targetIri: kind === 'restore' ? LIVE : target! } })
    admins.push({ request, opId, server: at, kind, acted: false, finished: false })
    lastAct += ` ${kind.toUpperCase()} ${opId}@${at}`
  }

  function roomWords() {
    return live().filter(name => site.owner(name)?.acting()).flatMap(name => wordsOf(htmlOf(site.owner(name)!.room()?.doc)))
  }

  function settleUndecided() {
    const stored = wordsOf(storedHtml())
    const rooms = roomWords()
    for (const word of [...undecided].filter(word => stored.includes(word) || !rooms.includes(word))) {
      undecided.delete(word)
      stored.includes(word) || removedByOp.add(word)
    }
  }

  function removes(before: string | null | undefined, after: string | null | undefined, beside?: string | null) {
    const kept = new Set([...wordsOf(after), ...wordsOf(beside)])
    wordsOf(before).filter(word => !kept.has(word)).forEach(word => (removedByOp.add(word), discardBack.delete(word), lateBack.delete(word)))
    kept.forEach(word => (removedByOp.delete(word), deletedFromDraft.delete(word)))
  }

  function act(admin: AdminOp) {
    const roll = choose.between(0, 9)
    const before = new Set(removedByOp)
    if (goneAt !== undefined) {
      admin.request.send({ type: 'done', opId: admin.opId, ok: false })
      lastAct += ` UNDONE ${admin.opId}`
    }
    else if (roll < 7 && admin.kind !== 'restore') {
      checkWrites()
      const current = site.api.draft
      if (current && admin.kind === 'publish') {
        removes(site.stored(), current.html)
        site.api.publish()
      }
      else if (current) {
        removes(current.html, site.stored())
        wordsOf(current.html).filter(word => removedByOp.has(word)).forEach(word => deletedFromDraft.add(word))
        site.api.discard()
      }
      note(site.stored())
      adminsOk.add(admin.opId)
      admin.request.send({ type: 'done', opId: admin.opId, ok: true })
      lastAct += ` ACT ${admin.opId}`
    }
    else if (roll < 7) {
      checkWrites()
      const html = choose.pick(storedHistory)
      const current = site.api.draft
      current ? removes(current.html, html, site.stored()) : removes(site.stored(), html)
      current ? site.api.draft = { ...current, html, version: current.version + 1 } : site.api.live = { html, version: site.api.live.version + 1 }
      note(html)
      choose.chance(0.3) && outsideWrite()
      adminsOk.add(admin.opId)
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
    admin.removed = new Set([...removedByOp].filter(word => !before.has(word)))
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
    if (goneAt !== undefined) {
      return
    }
    leaversMeetOutside()
    const kind = choose.pick(['add', 'add', 'same', 'remove'] as const)
    const now = site.stored() ?? ''
    const last = now.lastIndexOf('<p>')
    const current = site.api.draft
    if (current && choose.chance(0.25)) {
      checkWrites()
      removes(current.html, now)
      discardedOutside(current, now)
      site.api.discard()
      note(now)
      lastAct += ' OUTSIDE discard'
    }
    else if (kind === 'same' || (kind === 'remove' && last <= 0)) {
      site.api.live = { html: now, version: site.api.live.version + 1 }
      lastAct += ' OUTSIDE same'
    }
    else if (kind === 'remove') {
      checkWrites()
      writeOutside(now.slice(0, last))
      lastAct += ` OUTSIDE -${now.slice(last)}`
    }
    else {
      const word = `w${++words}`
      typed.set(word, 'outside')
      outsideWords.add(word)
      stalledOwners.size && stalledWords.add(word)
      writeOutside(`${now}<p>${word}</p>`)
      lastAct += ` OUTSIDE ${word}`
    }
    choose.chance(0.5) && hint()
  }

  function discardedOutside(draft: { iri: string, html: string }, now: string) {
    const server = live().find(name => site.owner(name)?.acting() && site.owner(name)!.room()?.target.iri === draft.iri)
    const roomHeld = server ? wordsOf(htmlOf(site.owner(server)!.room()?.doc)) : []
    const words = [...new Set([...wordsOf(draft.html), ...roomHeld])].filter(word => removedByOp.has(word) && !wordsOf(now).includes(word))
    server ? unshown.push({ iri: draft.iri, words, server, term: site.owner(server)!.term }) : excuseDiscard(words)
  }

  function landedAfterGivenUp(html: string) {
    const [, landing] = [...late].find(([call, { landsAt }]) => landsAt > 20_000 && !call.response && call.at + landsAt === site.clock.now()) ?? []
    landing && wordsOf(html).filter(word => removedByOp.has(word) && !landing.removed.has(word)).forEach(word => lateBack.add(word))
  }

  function excuseDiscard(words: string[]) {
    words.forEach(word => discardBack.add(word))
    words.length && (lastAct += ` UNSHOWN-DISCARD ${words.join(',')}`)
  }

  function discardsShown() {
    for (const pending of unshown.splice(0)) {
      const owner = crashed.has(pending.server) ? undefined : site.owner(pending.server)
      const outranked = live().some(name => site.owner(name)?.acting() && site.owner(name)!.term > pending.term)
      if (!owner?.acting() || owner.term !== pending.term || outranked) {
        excuseDiscard(pending.words)
      }
      else if (owner.room()?.target.iri === pending.iri) {
        unshown.push(pending)
      }
      else {
        pending.folding ??= new Set(running.get(pending.server))
        ;[...pending.folding].some(op => running.get(pending.server)?.has(op)) && unshown.push(pending)
      }
    }
  }

  function hint() {
    const one = open().find(one => connected(one) && !paused.has(one.server))
    if (!one) {
      return
    }
    one.window.send({ type: 'refresh' })
    lastAct += ` HINT ${one.label}`
  }

  function outsideAtTakeover() {
    lastAct += ' OUTSIDE-AT-FENCE'
    site.fault(call => call.request.method === 'PATCH' && call.url.includes('/_/collaboration_states') && !('forVersion' in (call.request.body as object)), () => {
      outsideWrite()
      return undefined
    })
  }

  function deleteComponent() {
    if (goneAt !== undefined || admins.some(({ finished }) => !finished)) {
      return
    }
    goneStored = site.stored()
    goneAt = site.clock.now()
    ;[...typed].forEach(([word, cookie]) => cookie !== 'outside' && !everStored.has(word) && excused.add(word))
    site.api.remove(LIVE)
    lastAct += ' DELETE-COMPONENT'
    choose.chance(0.5) && hint()
  }

  function answer(one: Seen) {
    const shown = one.conflict!
    if (shown.lost && choose.chance(0.5)) {
      checkWrites()
      one.conflict = one.again.shift()
      one.splitWhileRejoining = undefined
      changers.add(userOf(one.cookie))
      one.due.push(shown)
      lastAct += ` KEEP ${one.label} ${htmlOf(shown.doc)}`
      keepDue(one)
      return
    }
    one.conflict = one.again.shift()
    const still = new Set(wordsOf(htmlOf(docOf(one))))
    one.splitWhileRejoining?.forEach((before, word) => still.has(word) && (before ? moved.set(word, before) : moved.delete(word)))
    one.splitWhileRejoining = undefined
    shown.words.forEach(word => everStored.has(word) || still.has(word) || discarded.add(word))
    lastAct += ` THEIRS ${one.label}`
  }

  function windowsTick() {
    for (const one of open()) {
      const lock = one.lock
      if (lock?.waiting) {
        if (holds(lock.window.doc, lock.waiting.unlock.sv, lock.waiting.unlock.edit)) {
          finish(one, lock.window, lock.waiting.unlock)
        }
        else if (site.clock.now() - lock.waiting.since >= COVER_MS) {
          saw(one, lock.waiting.unlock)
          endJoin(one, lock.window, 'uncovered')
        }
      }
      else if (lock && site.clock.now() - lock.at >= LOCK_EXPIRES_MS) {
        endJoin(one, lock.window, 'expired')
      }
      ;[...one.unchecked.values()].forEach(({ unlock, since, window }) => {
        if (holds(window.doc, unlock.sv, unlock.edit)) {
          checkUnheld(one, window, unlock)
        }
        else if (site.clock.now() - since >= COVER_MS) {
          endJoin(one, window, 'uncovered')
        }
      })
      const pending = one.pending
      if (pending?.synced && !pending.hello && !pending.timedOut && site.clock.now() >= pending.deadline!) {
        pending.timedOut = true
        decide(one)
      }
    }
  }

  async function step1() {
    const roll = choose.between(0, 99)
    lastAct = String(roll)
    const someone = movable().length ? choose.pick(movable()) : undefined
    const asked = open().filter(one => one.conflict && connected(one) && !paused.has(one.server))
    const servers = live().filter(name => !paused.has(name))
    if (roll < 28 && someone) {
      type(someone)
    }
    else if (roll < 32 && someone) {
      erase(someone)
    }
    else if (roll < 35 && someone) {
      split(someone)
    }
    else if (roll < 40 && servers.length && goneAt === undefined) {
      await openWindow(choose.pick(servers))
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
      gap()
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
      gapAt = restarted
      ;[...seen.values()].filter(({ closed }) => closed !== undefined).forEach(wordsNotShownSavedGoWhenTheyLeave)
      site.redis.restart()
    }
    else if (roll < 79 && ops && choose.chance(0.1)) {
      deleteComponent()
    }
    else {
      await site.advance(choose.pick([50, 300, 700, 2500, 6000]))
    }
    await wake()
    admin()
    windowsTick()
  }

  function historyOf(gen: number) {
    return histories.get(gen) ?? histories.set(gen, new Y.Doc({ gc: false })).get(gen)!
  }

  function heldByRooms() {
    for (const name of SERVERS) {
      for (const [room, doc] of site.server(name).rooms.docs) {
        const gen = parseRoom(room)?.gen
        if (gen === undefined) {
          continue
        }
        doc.store.pendingDs && Y.applyUpdateV2(historyOf(gen), doc.store.pendingDs)
        if (watchedRooms.has(doc)) {
          continue
        }
        watchedRooms.add(doc)
        Y.applyUpdate(historyOf(gen), Y.encodeStateAsUpdate(doc))
        doc.on('update', (update: Uint8Array, origin: unknown) => {
          const source = (origin as { source?: string } | null)?.source
          ;(source === 'redis' || (source === 'local' && !running.get(name)?.size)) && Y.decodeUpdate(update).structs.flatMap(struct => struct instanceof Y.Item && struct.content instanceof Y.ContentString ? struct.content.str.match(WORD) ?? [] : []).filter(word => unlockedAt > (gapCut.get(word) ?? Infinity)).forEach(word => gapBack.add(word))
          Y.applyUpdate(historyOf(gen), update)
        })
      }
    }
  }

  function heldIn(gen: number) {
    const history = historyOf(gen)
    const at = Y.snapshot(history)
    const pending = history.store.pendingDs
    return pending ? Y.createSnapshot(Y.mergeDeleteSets([at.ds, Y.decodeUpdateV2(pending).ds]), at.sv) : at
  }

  function seedOfUnopened({ gen, y }: { gen: number, y: Uint8Array }, htmlHash: string) {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, y)
    const html = site.texts.toHtml(doc)
    const seed = site.texts.seed(html)
    return historyOf(gen).store.clients.size === 0 && site.texts.hash(html) === htmlHash && seed.length === y.length && seed.every((byte, at) => byte === y[at])
  }

  function rowsHeld(strict: boolean) {
    heldByRooms()
    const versions = goneAt === undefined ? [[LIVE, site.api.live, site.api.state], [site.api.draft?.iri, site.api.draft, site.api.draftState]] as const : []
    versions.forEach(([iri, version]) => version && versionHashes.set(`${iri} v${version.version}`, site.texts.hash(version.html)))
    for (const [iri, version, state] of versions) {
      const blob = state && decodeBlob(state.state, state.htmlHash)
      if (!version || !blob || Y.snapshotContainsUpdate(heldIn(blob.gen), blob.y) || seedOfUnopened(blob, state.htmlHash)) {
        continue
      }
      const stored = pendingRows.has(state.state) || versionHashes.get(`${iri} v${state.forVersion}`) === state.htmlHash
      stored && pendingRows.add(state.state)
      const loaded = live().some(name => site.owner(name)?.acting() && site.owner(name)?.room()?.target.iri === iri)
      const projected = new Y.Doc()
      Y.applyUpdate(projected, blob.y)
      ;(!stored || (strict && loaded)) && fail('I-row', `${iri === LIVE ? 'live' : 'draft'}'s row, labelled gen ${blob.gen} by term ${blob.term}, for v${state.forVersion} of v${version.version}, holds ${site.texts.toHtml(projected)}, a state no copy of its room held${stored ? ' after its room loaded' : `, and not the state of its stored HTML ${version.html}`}`)
    }
  }

  function checkWrites() {
    discardsShown()
    for (const { iri, contributors } of site.api.signed.slice(checkedSigned)) {
      const strangers = contributors.filter(user => !changers.has(user))
      strangers.length && fail('C1', `a save of ${iri} named ${strangers.join(', ')}, who never changed the text`)
    }
    checkedSigned = site.api.signed.length
    site.api.claimsRefused > claimsReported && fail('C5', `the API refused ${site.api.claimsRefused - claimsReported} signed claims`)
    claimsReported = site.api.claimsRefused
    for (const html of ownerWrites.slice(checkedWrites)) {
      const back = wordsOf(html).filter(word => removedByOp.has(word) && !discardBack.has(word) && !gapBack.has(word) && !lateBack.has(word))
      back.length && fail('I7', `${back.join(', ')} came back after an op removed them: ${html}`)
    }
    checkedWrites = ownerWrites.length
  }

  function check() {
    heldSince = opRunning() ? heldSince ?? site.clock.now() : undefined
    const now = stored()
    note(now)
    note(draft()?.html)
    const all = [now, draft()?.html ?? null, ...open().map(one => htmlOf(docOf(one)))]
    all.forEach((html, at) => {
      const list = wordsOf(html)
      const twice = list.filter((word, index) => list.indexOf(word) !== index && (moved.get(word)?.size ?? 0) < 2 && !discardBack.has(word) && !keptTwice.has(word))
      twice.length && fail('I2', `${at === 0 ? 'stored' : at === 1 ? 'the draft' : open()[at - 2]!.label} holds ${twice.join(', ')} twice`)
    })
    for (const version of goneAt === undefined ? [site.api.live, site.api.draft] : []) {
      const state = version === site.api.live ? site.api.state : site.api.draftState
      const projected = version && state?.forVersion === version.version && state.htmlHash === site.texts.hash(version.html) && decodeBlob(state.state, state.htmlHash)
      if (projected) {
        const doc = new Y.Doc()
        Y.applyUpdate(doc, projected.y)
        site.texts.toHtml(doc) !== version.html && fail('I3', `${version === site.api.live ? 'live' : 'draft'} v${version.version} stored ${version.html} but its state projects ${site.texts.toHtml(doc)}`)
      }
    }
    const blob = decodeBlob(site.api.state?.state, site.api.state?.htmlHash)
    if (blob) {
      blob.term < lastTerm && fail('I8', `the row's term fell from ${lastTerm} to ${blob.term}`)
      lastTerm = Math.max(lastTerm, blob.term)
    }
    checkWrites()
    rowsHeld(false)
    if (admins.every(({ finished }) => finished) && !open().some(one => one.due.length || one.inputLocked)) {
      for (const name of live().filter(at => site.owner(at)?.acting())) {
        const room = site.owner(name)!.room()
        const back = wordsOf(htmlOf(room?.doc)).filter(word => deletedFromDraft.has(word) && removedByOp.has(word) && !discardBack.has(word) && !gapBack.has(word) && !lateBack.has(word))
        back.length && fail('I7', `${back.join(', ')} came back into ${name}'s room ${room!.name} after the draft holding them was deleted`)
      }
    }
    if (goneAt === undefined) {
      settleUndecided()
      const present = new Set(wordsOf(storedHtml()))
      const gone = [...outsideWords].filter(word => !present.has(word) && !removedByOp.has(word) && !undecided.has(word) && !erased.has(word) && !stalledWords.has(word) && ![...seen.values()].some(one => keptOf(one).includes(word)))
      gone.length && fail('I10', `${gone.join(', ')} written outside but no longer stored (${now})`)
    }
    const fenceFailed = (call: Call) => call.request.method === 'PATCH' && call.url.includes('/_/collaboration_states/') && !(call.response && call.response.status >= 200 && call.response.status < 300)
    if (live().some(name => site.owner(name)?.acting() && site.owner(name)?.room())) {
      ownerLoadedCall = site.calls.length
    }
    else if (site.calls.slice(ownerLoadedCall).some(fenceFailed)) {
      unreachableOwnerAt = site.clock.now()
    }
    for (const one of open()) {
      one.inputLocked && one.lockedAt !== undefined && !paused.has(one.server) && site.clock.now() - one.lockedAt > LOCKED_MS && fail('I9', `${one.label} still read-only ${site.clock.now() - one.lockedAt} ms after its last lock`)
      one.joining !== undefined && ![...running.values()].some(ops => ops.size) && site.clock.now() - Math.max(one.joining, unlockedAt, unreachableOwnerAt) > HELD_JOIN_MS && fail('I9', `${one.label}'s join held ${site.clock.now() - one.joining} ms, ${site.clock.now() - unlockedAt} ms after the last op unlocked`)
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
      if (!who || who.server !== call.server) {
        fail('I11', `a write went out as ${call.request.headers.cookie} from ${call.server}`)
      }
      else if (who.closed !== undefined && (who.closedCall ?? 0) <= index) {
        who.writesAfterClose++
        const leaveSaves = Math.max(1, who.typedEnds.filter(at => at <= who.closed! && who.closed! - at <= LEAVING_MS).length)
        ;(who.refused || who.lost || call.at - who.closed > LEAVING_MS || who.writesAfterClose > leaveSaves) && fail('I11', `a write went out as ${who.label} at ${call.at} after it closed at ${who.closed}`)
      }
    }
    checkedCalls = site.calls.length
  }

  const owners = () => live().map(name => `${name}:${site.owner(name)?.term ?? '-'}${site.owner(name)?.acting() ? '*' : ''}`).join(',')
  const windows = () => open().map(one => `${one.label}${one.inputLocked ? 'L' : ''}${one.conflict ? 'C' : ''}${one.due.length ? 'K' : ''}${one.pending ? 'P' : ''}=${(htmlOf(docOf(one)) ?? '').replace(/<[^>]+>/g, ' ').trim()}`).join(' | ')

  function traceWrites(from: number) {
    trace && site.calls.slice(from).filter(call => call.request.method === 'PATCH').forEach((call) => {
      const body = call.request.body as { html?: string, state?: string, htmlHash?: string, collaborationStates?: { html: { state: string, htmlHash?: string, version?: number } } }
      const blob = decodeBlob(body.state ?? body.collaborationStates?.html.state, body.htmlHash ?? body.collaborationStates?.html.htmlHash)
      trace(`WRITE ${call.server} ${call.url.replace(/.*\/_api/, '')} ${call.request.headers.cookie} if=${call.request.headers['if-match'] ?? ''} sv=${body.collaborationStates?.html.version ?? ''} gen=${blob?.gen} term=${blob?.term} status=${call.response?.status} html=${body.html ?? '-'}`)
    })
  }

  function apartFrom(one: Seen) {
    const { doc, roomDoc } = one.window
    const room = Y.snapshot(roomDoc())
    const mine = Y.snapshot(doc)
    const own = new Set([doc.clientID, ...named.get(one.window) ?? [], ...owns.get(one.window)?.clients ?? []])
    const behind = (client: number) => (mine.sv.get(client) ?? 0) < (room.sv.get(client) ?? 0)
    const clients = [...new Set([...room.sv.keys(), ...mine.sv.keys()])]
    const apart = clients.filter(client => own.has(client) ? behind(client) : mine.sv.get(client) !== room.sv.get(client)).map(String)
    return covers(mine, room.ds) ? apart : [...apart, 'deletes']
  }

  async function settle() {
    await wake(true)
    site.api.conflicts = 0
    site.redis.messages.release()
    const writing = () => site.calls.some(call => call.request.method !== 'GET' && !call.settled && !crashed.has(call.server))
    for (let round = 0; round < 20 || (round < 40 && writing()); round++) {
      const before = site.calls.length
      for (const one of open().filter(one => one.conflict && connected(one))) {
        answer(one)
      }
      round === 2 && open().forEach(one => type(one))
      await site.advance(5000)
      admin()
      windowsTick()
      traceWrites(before)
      trace?.(`settle ${round} t=${site.clock.now()} ${lastAct} ${hooked.splice(0).join(';')} owners=${owners()} lease=${await site.lease()} calls=${site.calls.slice(before).map(call => `${call.server}:${call.request.method}:${call.url.replace(/.*\/_api/, '')}:${call.request.headers.cookie ?? ''}:${call.response?.status ?? '-'}`).join(' ')} stored=${stored()} draft=${draft()?.iri.slice(-7)}:v${draft()?.version}:${draft()?.html} target=${live().map(name => site.owner(name)?.room()?.target.iri.slice(-7)).join('/')} wins=${windows()}`)
      lastAct = ''
      check()
    }
    rowsHeld(true)
    for (const one of open().filter(one => connected(one) && !paused.has(one.server) && !crashed.has(one.server))) {
      const apart = apartFrom(one)
      apart.length && fail('drift', `${one.label} differs from its room on ${one.server} once everything settled, under ${apart.join(', ')}: ${htmlOf(one.window.doc)} beside ${htmlOf(one.window.roomDoc())}`)
    }
    const missing = [...typed.keys()].filter(word => typed.get(word) !== 'outside' && !everStored.has(word) && !erased.has(word) && !excused.has(word) && !discarded.has(word) && !open().some(one => one.conflict?.words.includes(word)))
    missing.length && trace?.(`END ${open().map(one => `${one.label} held=${one.held.join(',')} c=${one.conflict?.words.join(',') ?? '-'} k=${keptOf(one).join(',') || '-'} L=${one.inputLocked} P=${!!one.pending} html=${htmlOf(docOf(one))}`).join(' | ')}`)
    missing.length && fail('I1', `${missing.join(', ')} typed but never stored (${stored()})`)
    const editable = goneAt === undefined ? [] : open().map(({ label }) => label)
    editable.length && fail('gone', `${editable.join(', ')} still editable after the component was deleted`)
  }

  for (step = 0; step < steps && broken.length === 0; step++) {
    const before = site.calls.length
    termResets && step % TERM_RESET_EVERY === TERM_RESET_EVERY / 2 && await site.redis.client('test:term').del(namesOf(site.text).term).catch(() => 0)
    await step1()
    traceWrites(before)
    trace?.(`${step} t=${site.clock.now()} ${lastAct} ${hooked.splice(0).join(';')} owners=${owners()} calls=${site.calls.slice(before).map(call => `${call.server}:${call.request.method}:${call.url.replace(/.*\/_api/, '')}:${call.request.headers.cookie ?? ''}`).join(' ')} wins=${windows()}`)
    check()
  }
  broken.length || await settle()
  return { broken, typed: typed.size, steps: step, owners: [...terms], ops: opCount }
}

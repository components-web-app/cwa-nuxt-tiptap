// A seeded world of three servers, their windows, the fake API and the fake Redis co-editing one text through its owner: a chooser picks typing, closes, refusals, message delivery and drops, time, pauses, crashes, Redis restarts and API faults, and the owner's invariants are checked after every step.
import { appendFileSync } from 'node:fs'
import * as Y from 'yjs'
import { decodeStateBlob } from '../../src/runtime/server/text/state-blob'
import { seedRandom } from './seeded-random'
import { createOwnerSite } from './owner-site'
import type { Call, OwnerSite, Window } from './owner-site'

const SERVERS = ['a', 'b', 'c']
const LEAVING_MS = 10_000
const ACTING_MS = 10_000
const WORD = /\bw\d+\b/g

export interface Broken { invariant: string, step: number, seed: number, detail: string }

interface Seen { window: Window, opened: number, closed?: number, refused?: boolean, lost?: boolean, writesAfterClose: number }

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

export async function runOwnerWorld(seed: number, steps = 120) {
  seedRandom(seed)
  const choose = chooser(seed)
  const hooked: string[] = []
  const site: OwnerSite = await createOwnerSite({
    servers: SERVERS,
    hooks: server => ({
      outside: iri => hooked.push(`${server} outside ${iri}`),
      moved: iri => hooked.push(`${server} moved ${iri}`),
      failed: (iri, status, reason) => hooked.push(`${server} failed ${status} ${reason ?? ''}`),
    }),
  })
  const broken: Broken[] = []
  const seen = new Map<string, Seen>()
  const typed = new Map<string, string>()
  const erased = new Set<string>()
  const moved = new Map<string, Set<string>>()
  const undoneOthers = new Set<string>()
  const beside = new Map<string, string[]>()
  const excused = new Set<string>()
  const crashed = new Set<string>()
  const paused = new Map<string, number>()
  const terms = new Set<number>()
  let words = 0
  let step = 0
  let lastTerm = 0
  let checkedCalls = 0
  let restarted = -Infinity
  let lastAct = ''

  const fail = (invariant: string, detail: string) => broken.push({ invariant, step, seed, detail })
  const live = () => SERVERS.filter(name => !crashed.has(name))
  const open = () => [...seen.values()].filter(({ closed, lost }) => closed === undefined && !lost)
  const movable = () => open().filter(({ window }) => !paused.has(window.server))

  site.redis.messages.hold()

  async function openWindow(at: string) {
    const window = await site.open(at, `cookie-${seen.size + 1}`)
    lastAct += ` OPEN ${window.id}`
    seen.set(window.cookie, { window, opened: site.clock.now(), writesAfterClose: 0 })
    return window
  }

  const anchor = await openWindow('a')

  function type({ window }: Seen) {
    const word = `w${++words}`
    typed.set(word, window.cookie)
    beside.set(word, wordsOf((window.html() ?? '').split('<p>').at(-1)))
    lastAct += ` TYPE ${word}@${window.id}`
    window.type(word)
  }

  function erase({ window }: Seen) {
    const before = new Set(wordsOf(window.html()))
    const last = window.text().match(/ w\d+$/)?.[0]
    if (!last) {
      return
    }
    lastAct += ` ERASE${last}@${window.id}`
    window.erase(last.length)
    const after = new Set(wordsOf(window.html()))
    before.forEach(word => after.has(word) || erased.add(word))
  }

  function split({ window }: Seen) {
    const html = window.html() ?? ''
    const at = html.lastIndexOf(' w')
    if (at <= 0) {
      return
    }
    const word = wordsOf(html.slice(at))[0]!
    moved.set(word, new Set([...moved.get(word) ?? [], window.id]))
    lastAct += ` SPLIT ${word}@${window.id}`
    site.texts.replace(window.doc, `${html.slice(0, at)}</p><p>${html.slice(at + 1)}`)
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
    const elsewhere = new Set(live().filter(name => name !== victim).flatMap(name => [...site.server(name).rooms.docs.values()].flatMap(doc => wordsOf(site.texts.toHtml(doc)))))
    wordsOf(site.stored()).forEach(word => elsewhere.add(word))
    open().filter(({ window }) => window.server === victim).forEach((one) => {
      one.lost = true
      one.closed = site.clock.now()
      wordsOf(one.window.html()).forEach(word => elsewhere.has(word) || excused.add(word))
    })
    crashed.add(victim)
    paused.delete(victim)
    lastAct += ` CRASH ${victim}`
    await site.crash(victim)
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
    lastAct += ` ${refuse ? 'REFUSE' : 'CLOSE'} ${one.window.id}`
    if (refuse) {
      one.refused = true
      wordsOf(one.window.html()).forEach(word => typed.get(word) === one.window.cookie && excused.add(word))
      const room = site.server(one.window.server).rooms.doc(one.window.room)
      const before = wordsOf(site.texts.toHtml(room))
      one.window.refuse()
      const after = new Set(wordsOf(site.texts.toHtml(room)))
      const inTheirParagraph = (word: string) => (beside.get(word) ?? []).some(neighbour => moved.get(neighbour)?.has(one.window.id))
      before.filter(word => !after.has(word) && typed.get(word) !== one.window.cookie && inTheirParagraph(word)).forEach((word) => {
        undoneOthers.add(word)
        excused.add(word)
      })
      return
    }
    one.window.close()
  }

  async function act() {
    const roll = choose.between(0, 99)
    lastAct = String(roll)
    const someone = movable().length ? choose.pick(movable()) : undefined
    if (roll < 30 && someone) {
      type(someone)
    }
    else if (roll < 35 && someone) {
      erase(someone)
    }
    else if (roll < 38 && someone) {
      split(someone)
    }
    else if (roll < 44 && live().filter(name => !paused.has(name)).length) {
      await openWindow(choose.pick(live().filter(name => !paused.has(name))))
    }
    else if (roll < 49 && someone && someone.window !== anchor) {
      close(someone)
    }
    else if (roll < 50 && someone && someone.window !== anchor) {
      close(someone, true)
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
      site.redis.restart()
    }
    else {
      await site.advance(choose.pick([50, 300, 700, 2500, 6000]))
    }
    await wake()
  }

  function check() {
    const stored = site.stored()
    const blob = decodeStateBlob(site.api.state?.state)
    const all = [stored, ...open().map(({ window }) => window.html())]
    all.forEach((html, at) => {
      const list = wordsOf(html)
      const twice = list.filter((word, index) => list.indexOf(word) !== index && (moved.get(word)?.size ?? 0) < 2)
      twice.length && fail('I2', `${at === 0 ? 'stored' : open()[at - 1]!.window.id} holds ${twice.join(', ')} twice`)
    })
    if (blob && site.api.state?.forVersion === site.api.live.version) {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, blob.y)
      site.texts.toHtml(doc) !== stored && fail('I3', `stored ${stored} but its state projects ${site.texts.toHtml(doc)}`)
    }
    if (blob) {
      blob.term < lastTerm && fail('I8', `the row's term fell from ${lastTerm} to ${blob.term}`)
      lastTerm = Math.max(lastTerm, blob.term)
    }
    const acting = live().filter(name => site.owner(name)?.acting())
    acting.forEach(name => terms.add(site.owner(name)!.term))
    acting.length > 1 && site.clock.now() - restarted > ACTING_MS && fail('one owner', `${acting.join(' and ')} both act as owner`)
    for (const call of site.calls.slice(checkedCalls)) {
      if (call.request.method === 'GET') {
        continue
      }
      const who = seen.get(call.request.headers.cookie ?? '')
      if (!who || who.window.server !== call.server) {
        fail('I11', `a write went out as ${call.request.headers.cookie} from ${call.server}`)
      }
      else if (who.closed !== undefined && who.closed <= call.at) {
        who.writesAfterClose++
        ;(who.refused || who.lost || call.at - who.closed > LEAVING_MS || who.writesAfterClose > 1) && fail('I11', `a write went out as ${who.window.id} after it closed`)
      }
    }
    checkedCalls = site.calls.length
  }

  const trace = process.env.OWNER_WORLD_TRACE ? (line: string) => appendFileSync(process.env.OWNER_WORLD_TRACE!, `${line}\n`) : undefined
  async function settle() {
    await wake(true)
    site.api.conflicts = 0
    site.redis.messages.release()
    for (const one of open()) {
      type(one)
    }
    for (let round = 0; round < 12; round++) {
      const before = site.calls.length
      await site.advance(5000)
      trace?.(`settle ${round} t=${site.clock.now()} ${hooked.splice(0).join(';')} owners=${live().map(name => `${name}:${site.owner(name)?.term ?? '-'}${site.owner(name)?.acting() ? '*' : ''}`).join(',')} lease=${await site.lease()} calls=${site.calls.slice(before).map(call => `${call.server}:${call.request.method}:${call.url.replace(/.*\/_api/, '')}:${call.request.headers.cookie ?? ''}:${call.response?.status ?? '-'}`).join(' ')} stored=${site.stored()}`)
      check()
    }
    const stored = new Set(wordsOf(site.stored()))
    for (let grew = true; grew;) {
      grew = false
      for (const [word, neighbours] of beside) {
        if (!stored.has(word) && !excused.has(word) && neighbours.some(neighbour => undoneOthers.has(neighbour) || (excused.has(neighbour) && !stored.has(neighbour)))) {
          undoneOthers.add(word)
          excused.add(word)
          grew = true
        }
      }
    }
    const missing = [...typed.keys()].filter(word => !stored.has(word) && !erased.has(word) && !excused.has(word))
    missing.length && fail('I1', `${missing.join(', ')} typed but never stored (${site.stored()})`)
  }

  for (step = 0; step < steps && broken.length === 0; step++) {
    const before = site.calls.length
    await act()
    trace?.(`${step} t=${site.clock.now()} ${lastAct} ${hooked.splice(0).join(';')} owners=${live().map(name => `${name}:${site.owner(name)?.term ?? '-'}${site.owner(name)?.acting() ? '*' : ''}`).join(',')} calls=${site.calls.slice(before).map(call => `${call.server}:${call.request.method}:${call.url.replace(/.*\/_api/, '')}:${call.request.headers.cookie ?? ''}`).join(' ')} wins=${open().map(({ window }) => `${window.id}=${window.text().replace(/\n+/g, '/')}`).join(' | ')}`)
    check()
  }
  broken.length || await settle()
  return { broken, typed: typed.size, steps: step, owners: [...terms], undoneOthers: [...undoneOthers] }
}

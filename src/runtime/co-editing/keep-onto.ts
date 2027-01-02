// Keep mine as the window's own typing: a message's own lost words, as the words shown with them visible, or none when any can't show, and, at Keep mine, worked out on a copy first, any own update the room never got, put in under its own IDs, then, unless the live doc changed meanwhile, the same typing on the live doc as the window's own, under the editor's own ID, of each lost word and held key, typed under the words' own ID, at its place among the items the text shows now, found by item and never by string, with the words' marks and attributes, each stretch of letters put back together, across its own marks, that would land against another word's letters, other than the nearest ones beside it in the words that the text keeps, moved across that word to its edge, making only the erasures the held keys made, as the held port gives them, and touching nothing else anyone typed or erased, or nothing at all when a run would land inside another word, when the words hold typing under any other ID the text lacks, as after its history was rebuilt, when anything to put back stands in something the text removed, would land deleted, doesn't fit the schema, or needs an editor ID the join doesn't name.
import * as Y from 'yjs'
import { copyAt, copyOf } from './copy'
import { anyDeleted, below, minus, overlap, rangesOf, union } from './delete-sets'
import type { DeleteSet } from './delete-sets'
import type { LockPorts } from './contracts'

export type Fits = (doc: Y.Doc) => boolean

export interface Keeping { words: Y.Doc, lost: DeleteSet, own?: Uint8Array, erased?: DeleteSet }

export interface KeepDeps { fits: Fits, named: ReadonlySet<number> }

type Attributes = Record<string, unknown>

interface Walk {
  shown: DeleteSet
  lost: DeleteSet
  erased: DeleteSet
  known: Y.Doc
  typed: Y.Doc
  words: Y.Doc
  into: Y.Doc
  started: number
  marks: WeakMap<Y.Item, Attributes>
}

interface Piece { id: Y.ID, length: number, text?: string, embed?: object, marks: Attributes }

interface Char { id: Y.ID, char: string }

interface Cursor { index: number, moved?: { at: number, length: number }, open: Map<string, { value: unknown, from: number, inside?: number }>, stretch: Piece[] }

type Segment = 'shown' | 'lost' | 'new' | 'gone'

const WORD = /[\p{L}\p{M}\p{N}_]/u
const SPACE = /\s/u

const FRAGMENT = 'default'
export const KEEP_ORIGIN = Symbol('cwa:keep')

export function keysErasing(held: LockPorts['held']): LockPorts['held'] {
  return (copy) => {
    const shown = held(copy)
    return { ...shown, erased: minus(Y.snapshot(shown.words).ds, Y.snapshot(copy).ds) }
  }
}

const pending = (doc: Y.Doc) => !!doc.store.pendingStructs || !!doc.store.pendingDs

function idsOf(struct: Y.Item | Y.GC | Y.Skip) {
  return struct instanceof Y.Item ? Array.from({ length: struct.length }, (_, at) => Y.createID(struct.id.client, struct.id.clock + at)) : []
}

function shownOf(doc: Y.Doc) {
  const shown = Y.createDeleteSet()
  doc.store.clients.forEach((structs, client) => {
    const items = structs.flatMap(struct => struct instanceof Y.Item && !struct.deleted ? [{ clock: struct.id.clock, len: struct.length }] : [])
    items.length && rangesOf(shown).set(client, items)
  })
  return shown
}

export function shownLost(source: Y.Doc, lost: DeleteSet): { words: Y.Doc, lost?: DeleteSet } {
  const now = Y.snapshot(source)
  const words = rangesOf(overlap(lost, now.ds)).size ? copyAt(source, Y.createSnapshot(minus(now.ds, lost), now.sv)) : source
  const shown = Y.snapshot(words).ds
  const hidden = (id: Y.ID) => id.clock >= Y.getState(words.store, id.client) || Y.isDeleted(shown, id)
  return anyDeleted(lost, hidden) ? { words } : { words, lost }
}

const known = (walk: Walk, id: Y.ID) => id.clock < Y.getState(walk.known.store, id.client)
const shownKnown = (walk: Walk, id: Y.ID) => known(walk, id) && !Y.isDeleted(walk.shown, id)

const itemIn = (doc: Y.Doc, id: Y.ID) => id.clock < Y.getState(doc.store, id.client) ? Y.getItem(doc.store, id) as Y.Item : undefined

const inWords = (walk: Walk, id: Y.ID) => itemIn(walk.words, id)

const shownIn = (doc: Y.Doc, id: Y.ID) => !!itemIn(doc, id) && !itemIn(doc, id)!.deleted

function shownAny(doc: Y.Doc, item: Y.Item) {
  for (let clock = item.id.clock; clock < item.id.clock + item.length;) {
    const from = itemIn(doc, Y.createID(item.id.client, clock))
    if (!from) {
      return false
    }
    if (!from.deleted) {
      return true
    }
    clock = from.id.clock + from.length
  }
  return false
}

function runsOf(walk: Walk, item: Y.Item): [number, number][] {
  const end = item.id.clock + item.length
  if (!known(walk, item.id)) {
    return shownAny(walk.typed, item) ? [[item.id.clock, end]] : []
  }
  const ranges = rangesOf(walk.lost).get(item.id.client) ?? []
  return ranges.flatMap(({ clock, len }) => Math.max(clock, item.id.clock) < Math.min(clock + len, end) ? [[Math.max(clock, item.id.clock), Math.min(clock + len, end)] as [number, number]] : [])
}

const mine = (walk: Walk, item: Y.Item) => runsOf(walk, item).length > 0

const putting = (walk: Walk, item: Y.Item) => mine(walk, item) && shownAny(walk.words, item)

const typeOf = (item: Y.Item) => (item.content as Y.ContentType).type

const intoOf = (walk: Walk, item: Y.Item) => typeOf(Y.getItem(walk.into.store, item.id) as Y.Item)

function marksIn(walk: Walk, text: Y.AbstractType<unknown>) {
  const current = new Map<string, unknown>()
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) {
      continue
    }
    if (item.content instanceof Y.ContentFormat) {
      item.content.value === null ? current.delete(item.content.key) : current.set(item.content.key, item.content.value)
    }
    else {
      walk.marks.set(item, Object.fromEntries(current))
    }
  }
}

function marksOf(walk: Walk, item: Y.Item) {
  walk.marks.has(item) || marksIn(walk, item.parent as Y.AbstractType<unknown>)
  return walk.marks.get(item) ?? {}
}

const withMarks = (marks: Attributes) => JSON.parse(JSON.stringify(marks)) as Attributes

function piecesOf(walk: Walk, client: number, [start, stop]: [number, number]) {
  const pieces: Piece[] = []
  for (let clock = start; clock < stop;) {
    const from = inWords(walk, Y.createID(client, clock))
    if (!from) {
      return pieces
    }
    const end = Math.min(from.id.clock + from.length, stop)
    const id = Y.createID(client, clock)
    if (!from.deleted && from.content instanceof Y.ContentString) {
      pieces.push({ id, length: end - clock, text: from.content.str.slice(clock - from.id.clock, end - from.id.clock), marks: marksOf(walk, from) })
    }
    else if (!from.deleted && from.content instanceof Y.ContentEmbed) {
      pieces.push({ id, length: 1, embed: from.content.embed as object, marks: marksOf(walk, from) })
    }
    clock = end
  }
  return pieces
}

function charsOf(text: Y.XmlText) {
  const chars: Char[] = []
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || item.content instanceof Y.ContentFormat) {
      continue
    }
    const str = item.content instanceof Y.ContentString ? item.content.str : '\uFFFC'
    for (let at = 0; at < item.length; at++) {
      chars.push({ id: Y.createID(item.id.client, item.id.clock + at), char: str[at] ?? '\uFFFC' })
    }
  }
  return chars
}

function shownNext(doc: Y.Doc, id: Y.ID, step: -1 | 1) {
  const item = Y.getItem(doc.store, id)
  if (!(item instanceof Y.Item)) {
    return undefined
  }
  const inside = step < 0 ? id.clock > item.id.clock : id.clock < item.id.clock + item.length - 1
  if (inside) {
    return Y.createID(id.client, id.clock + step)
  }
  for (let next = step < 0 ? item.left : item.right; next; next = step < 0 ? next.left : next.right) {
    if (!next.deleted && !(next.content instanceof Y.ContentFormat)) {
      return Y.createID(next.id.client, step < 0 ? next.id.clock + next.length - 1 : next.id.clock)
    }
  }
  return undefined
}

const edgeOf = (piece: Piece, last: boolean) => piece.text?.[last ? piece.text.length - 1 : 0] ?? '\uFFFC'

const sameId = (one: Y.ID | undefined, other: Y.ID) => !!one && one.client === other.client && one.clock === other.clock

function glued(walk: Walk, edge: string, near: Char | undefined, was: Y.ID | undefined) {
  const ours = !!near && near.id.client === walk.into.clientID && near.id.clock >= walk.started
  return WORD.test(edge) && !!near && WORD.test(near.char) && !ours && !sameId(was, near.id)
}

function keptNext(walk: Walk, id: Y.ID, step: -1 | 1) {
  let next = shownNext(walk.typed, id, step)
  while (next && (!known(walk, next) || Y.isDeleted(walk.lost, next))) {
    next = shownNext(walk.typed, next, step)
  }
  return next
}

function placeOf(walk: Walk, pieces: Piece[], into: Y.XmlText, at: number) {
  const chars = charsOf(into)
  const first = pieces[0]!
  const last = pieces[pieces.length - 1]!
  const head = edgeOf(first, false)
  const tail = edgeOf(last, true)
  const left = glued(walk, head, chars[at - 1], keptNext(walk, first.id, -1))
  const right = glued(walk, tail, chars[at], keptNext(walk, Y.createID(last.id.client, last.id.clock + last.length - 1), 1))
  let to = at
  if (left === right) {
    return left ? undefined : at
  }
  if (right && SPACE.test(head)) {
    while (to < chars.length && WORD.test(chars[to]!.char)) {
      to++
    }
    return to
  }
  if (left && SPACE.test(tail)) {
    while (to > 0 && WORD.test(chars[to - 1]!.char)) {
      to--
    }
    return to
  }
  return undefined
}

const lengthOf = (pieces: Piece[]) => pieces.reduce((sum, piece) => sum + piece.length, 0)

function insertPieces(into: Y.XmlText, at: number, pieces: Piece[]) {
  let index = at
  for (const piece of pieces) {
    piece.text === undefined ? into.insertEmbed(index, piece.embed!, withMarks(piece.marks)) : into.insert(index, piece.text, withMarks(piece.marks))
    index += piece.length
  }
  return index - at
}

function advance(cursor: Cursor, by: number) {
  cursor.index += by
  const moved = cursor.moved
  if (moved && cursor.index >= moved.at) {
    cursor.index += moved.length
    cursor.moved = undefined
  }
}

function putAt(cursor: Cursor, at: number, length: number) {
  const moved = cursor.moved
  moved && at <= moved.at && (moved.at += length)
  at < cursor.index && cursor.open.forEach(span => span.from >= at && (span.from += length))
  at > cursor.index ? cursor.moved = { at, length } : cursor.index += length
}

function putRun(walk: Walk, cursor: Cursor, client: number, run: [number, number]) {
  cursor.stretch.push(...piecesOf(walk, client, run))
  return true
}

function settleInside(cursor: Cursor, at: number) {
  for (const span of cursor.open.values()) {
    if (at > cursor.index && (span.inside !== undefined || span.from >= cursor.index)) {
      span.from = at + (span.inside ?? 0)
    }
    else if (at === cursor.index && span.inside !== undefined) {
      span.from += span.inside
    }
    span.inside = undefined
  }
}

function flush(walk: Walk, cursor: Cursor, into: Y.AbstractType<unknown> | Y.XmlText) {
  const pieces = cursor.stretch.splice(0)
  if (!pieces.length) {
    return true
  }
  if (!(into instanceof Y.XmlText)) {
    return false
  }
  const at = placeOf(walk, pieces, into, cursor.index)
  if (at === undefined || (at > cursor.index && cursor.moved)) {
    return false
  }
  settleInside(cursor, at)
  putAt(cursor, at, insertPieces(into, at, pieces))
  return true
}

function erase(cursor: Cursor, into: Y.XmlText, length: number) {
  const moved = cursor.moved
  if (moved && cursor.index + length > moved.at) {
    return false
  }
  moved && (moved.at -= length)
  into.delete(cursor.index, length)
  return true
}

function passShown(walk: Walk, cursor: Cursor, into: Y.XmlText, item: Y.Item, [start, stop]: [number, number]) {
  if (item.deleted && Y.isDeleted(walk.erased, Y.createID(item.id.client, start))) {
    return erase(cursor, into, stop - start)
  }
  const others = !inWords(walk, Y.createID(item.id.client, start))
  others && cursor.open.forEach(span => span.from === cursor.index && (span.from += stop - start))
  advance(cursor, stop - start)
  return true
}

function segmentOf(walk: Walk, id: Y.ID): Segment {
  if (!known(walk, id)) {
    return 'new'
  }
  if (!Y.isDeleted(walk.shown, id)) {
    return 'shown'
  }
  return Y.isDeleted(walk.lost, id) ? 'lost' : 'gone'
}

function segmentsOf(walk: Walk, item: Y.Item) {
  const segments: [Segment, number, number][] = []
  for (let clock = item.id.clock; clock < item.id.clock + item.length; clock++) {
    const kind = segmentOf(walk, Y.createID(item.id.client, clock))
    const last = segments[segments.length - 1]
    last?.[0] === kind ? last[2] = clock + 1 : segments.push([kind, clock, clock + 1])
  }
  return segments
}

function walkText(walk: Walk, cursor: Cursor, item: Y.Item, into: Y.XmlText) {
  for (const [kind, start, stop] of segmentsOf(walk, item)) {
    const ok = kind === 'shown' ? flush(walk, cursor, into) && passShown(walk, cursor, into, item, [start, stop]) : kind === 'gone' || putRun(walk, cursor, item.id.client, [start, stop])
    if (!ok) {
      return false
    }
  }
  return true
}

function putType(walk: Walk, item: Y.Item, into: Y.AbstractType<unknown>, at: number) {
  const made = (typeOf(inWords(walk, item.id)!) as Y.XmlElement | Y.XmlText).clone()
  ;(into as Y.XmlElement).insert(at, [made])
}

function anyPutIn(walk: Walk, type: Y.AbstractType<unknown>): boolean {
  for (let item = type._start; item; item = item.right) {
    if (mine(walk, item) || (item.content instanceof Y.ContentType && anyPutIn(walk, typeOf(item)))) {
      return true
    }
  }
  return [...type._map.values()].some(item => mine(walk, item))
}

function attributesIn(walk: Walk, item: Y.Item, into: Y.XmlElement) {
  const from = inWords(walk, item.id)
  const element = from && !from.deleted && typeOf(from)
  element && element._map.forEach((set, key) => {
    putting(walk, set) && into.setAttribute(key, set.content.getContent()[set.length - 1] as string)
  })
}

function placeIn(walk: Walk, from: Y.AbstractType<unknown>, into: Y.AbstractType<unknown>): boolean {
  const cursor: Cursor = { index: 0, open: new Map(), stretch: [] }
  const close = (key: string) => {
    const span = cursor.open.get(key)
    span && cursor.index > span.from && (into as Y.XmlText).format(span.from, cursor.index - span.from, { [key]: span.value })
    cursor.open.delete(key)
  }
  for (let item = from._start; item; item = item.right) {
    if (!(item.content instanceof Y.ContentString || item.content instanceof Y.ContentEmbed || item.content instanceof Y.ContentDeleted || (item.content instanceof Y.ContentFormat && putting(walk, item))) && !flush(walk, cursor, into)) {
      return false
    }
    if (item.content instanceof Y.ContentFormat) {
      const { key, value } = item.content
      const bound = shownIn(walk.words, item.id) || (shownKnown(walk, item.id) && !item.deleted)
      bound && close(key)
      putting(walk, item) && cursor.open.set(key, { value, from: cursor.index, ...(cursor.stretch.length && { inside: lengthOf(cursor.stretch) }) })
      continue
    }
    if (item.content instanceof Y.ContentType) {
      if (shownKnown(walk, item.id) && item.deleted) {
        ;(into as Y.XmlElement).delete(cursor.index, 1)
      }
      else if (shownKnown(walk, item.id)) {
        if (!placeType(walk, item)) {
          return false
        }
        cursor.index += 1
      }
      else if (putting(walk, item)) {
        putType(walk, item, into, cursor.index)
        cursor.index += 1
      }
      else if (anyPutIn(walk, typeOf(item))) {
        return false
      }
      continue
    }
    if (into instanceof Y.XmlText) {
      if (!walkText(walk, cursor, item, into)) {
        return false
      }
    }
    else if (mine(walk, item)) {
      return false
    }
  }
  if (!flush(walk, cursor, into) || cursor.moved) {
    return false
  }
  ;[...cursor.open.keys()].forEach(close)
  return true
}

function placeType(walk: Walk, item: Y.Item) {
  const into = intoOf(walk, item)
  into instanceof Y.XmlElement && attributesIn(walk, item, into)
  return placeIn(walk, typeOf(item), into as Y.AbstractType<unknown>)
}

interface Typing { walk: Omit<Walk, 'into' | 'started'>, merged?: Y.Doc }

function typingOf(room: Y.Doc, words: Y.Doc, lost: DeleteSet, erased: DeleteSet): Typing {
  const now = Y.snapshot(room)
  const hidden = minus(overlap(below(shownOf(words), now.sv), now.ds), lost)
  const at = Y.snapshot(words)
  const source = words.gc ? copyOf(words) : words
  const shownWords = copyAt(source, Y.createSnapshot(union([at.ds, hidden]), at.sv))
  const unerased = copyAt(source, Y.createSnapshot(minus(at.ds, minus(shownOf(room), erased)), at.sv))
  const held = Y.encodeStateAsUpdate(unerased, Y.encodeStateVector(room))
  unerased.destroy()
  const strangers = new Set(Y.decodeUpdate(held).structs.map(struct => struct.id.client))
  const unknown = anyDeleted(lost, id => id.clock >= Y.getState(room.store, id.client))
  const foreign = unknown || [...strangers].some(client => client !== words.clientID || Y.getState(room.store, client) > 0)
  const merged = foreign ? undefined : copyOf(room, held)
  return { walk: { shown: now.ds, lost, erased, known: room, typed: words, words: shownWords, marks: new WeakMap() }, ...(merged && { merged }) }
}

function typeIn({ walk, merged }: Typing, into: Y.Doc, origin?: symbol) {
  let placed = false
  const typing = () => {
    placed = placeIn({ ...walk, into, started: Y.getState(into.store, into.clientID) }, merged!.getXmlFragment(FRAGMENT) as Y.AbstractType<unknown>, into.getXmlFragment(FRAGMENT) as Y.AbstractType<unknown>)
  }
  into.transact(typing, origin)
  return placed
}

function ended(typing: Typing) {
  typing.walk.words.destroy()
  typing.merged?.destroy()
}

function lands(after: Y.Doc, update: Uint8Array, from: Y.Doc) {
  const { structs, ds } = Y.decodeUpdate(update)
  const now = Y.snapshot(after).ds
  const deleted = (id: Y.ID) => id.clock >= Y.getState(from.store, id.client) && !Y.isDeleted(ds, id) && Y.isDeleted(now, id)
  return !structs.flatMap(idsOf).some(deleted)
}

function erasesNothingShown(after: Y.Doc, room: Y.Doc, keys: DeleteSet) {
  const before = Y.snapshot(room).ds
  const erased = minus(Y.snapshot(after).ds, before)
  const shownText = (id: Y.ID) => id.clock < Y.getState(room.store, id.client) && !Y.isDeleted(keys, id) && !((Y.getItem(after.store, id) as Y.Item).content instanceof Y.ContentFormat)
  return !anyDeleted(erased, shownText)
}

function namedFor(live: Y.Doc, own: Uint8Array, named: ReadonlySet<number>) {
  const added = Y.decodeUpdate(own).structs.filter(struct => struct.id.clock + struct.length > Y.getState(live.store, struct.id.client))
  return added.every(struct => struct.id.client === live.clientID || named.has(struct.id.client))
}

function worked(live: Y.Doc, room: Y.Doc, { words, lost, own, erased = Y.createDeleteSet() }: Keeping, { fits, named }: KeepDeps) {
  if (pending(room) || (own && !namedFor(live, own, named))) {
    return undefined
  }
  const typing = typingOf(room, words, lost, erased)
  const into = copyOf(room)
  into.clientID = live.clientID
  const typed = !!typing.merged && !pending(typing.merged) && typeIn(typing, into)
  const update = Y.encodeStateAsUpdate(into, Y.encodeStateVector(room))
  const placed = typed && !pending(into) && lands(into, update, room) && (!own || lands(into, own, live)) && erasesNothingShown(into, room, erased) && fits(into)
  into.destroy()
  placed || ended(typing)
  return placed ? typing : undefined
}

export function keepInto(live: Y.Doc, keeping: Keeping, deps: KeepDeps) {
  const { own } = keeping
  const room = copyOf(live, ...own ? [own] : [])
  const typing = worked(live, room, keeping, deps)
  own && typing && Y.applyUpdate(live, own, KEEP_ORIGIN)
  const still = !!typing && Y.equalSnapshots(Y.snapshot(live), Y.snapshot(room))
  still && typeIn(typing!, live, KEEP_ORIGIN)
  typing && ended(typing)
  room.destroy()
  return still
}

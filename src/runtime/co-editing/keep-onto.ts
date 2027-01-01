// Keep mine as the window's own typing: a message's own lost words, as the words shown with them visible, or none when any can't show, and, at Keep mine, worked out on a copy first, any own update the room never got, put in under its own IDs, then, unless the live doc changed meanwhile, the same typing on the live doc as the window's own, under the editor's own ID, of each lost word and held key, typed under the words' own ID, at its place among the items the text shows now, found by item and never by string, with the words' marks and attributes, touching nothing anyone typed or erased, or nothing at all when the words hold typing under any other ID the text lacks, as after its history was rebuilt, when anything to put back stands in something the text removed, would land deleted, doesn't fit the schema, or needs an editor ID the join doesn't name.
import * as Y from 'yjs'
import { copyAt, copyOf } from './copy'
import { anyDeleted, below, minus, overlap, rangesOf, union } from './delete-sets'
import type { DeleteSet } from './delete-sets'

export type Fits = (doc: Y.Doc) => boolean

export interface Keeping { words: Y.Doc, lost: DeleteSet, own?: Uint8Array }

export interface KeepDeps { fits: Fits, named: ReadonlySet<number> }

type Attributes = Record<string, unknown>

interface Walk {
  shown: DeleteSet
  lost: DeleteSet
  known: Y.Doc
  typed: Y.Doc
  words: Y.Doc
  into: Y.Doc
  marks: WeakMap<Y.Item, Attributes>
}

const FRAGMENT = 'default'
export const KEEP_ORIGIN = Symbol('cwa:keep')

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

function putText(walk: Walk, client: number, [start, stop]: [number, number], into: Y.XmlText, at: number) {
  let index = at
  for (let clock = start; clock < stop;) {
    const from = inWords(walk, Y.createID(client, clock))
    if (!from) {
      return index - at
    }
    const end = Math.min(from.id.clock + from.length, stop)
    if (!from.deleted && from.content instanceof Y.ContentString) {
      const text = from.content.str.slice(clock - from.id.clock, end - from.id.clock)
      into.insert(index, text, withMarks(marksOf(walk, from)))
      index += text.length
    }
    else if (!from.deleted && from.content instanceof Y.ContentEmbed) {
      into.insertEmbed(index, from.content.embed as object, withMarks(marksOf(walk, from)))
      index += 1
    }
    clock = end
  }
  return index - at
}

function putRuns(walk: Walk, item: Y.Item, into: Y.XmlText, at: number) {
  let length = 0
  for (const run of runsOf(walk, item)) {
    length += putText(walk, item.id.client, run, into, at + length)
  }
  return length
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
  let index = 0
  const open = new Map<string, { value: unknown, from: number }>()
  const close = (key: string) => {
    const span = open.get(key)
    span && index > span.from && (into as Y.XmlText).format(span.from, index - span.from, { [key]: span.value })
    open.delete(key)
  }
  for (let item = from._start; item; item = item.right) {
    if (item.content instanceof Y.ContentFormat) {
      const { key, value } = item.content
      const bound = shownIn(walk.words, item.id) || (shownKnown(walk, item.id) && !item.deleted)
      bound && close(key)
      putting(walk, item) && open.set(key, { value, from: index })
      continue
    }
    if (shownKnown(walk, item.id) && !item.deleted) {
      const placed = !(item.content instanceof Y.ContentType) || placeType(walk, item)
      if (!placed) {
        return false
      }
      index += item.length
      continue
    }
    if (shownKnown(walk, item.id)) {
      ;(into as Y.XmlText).delete(index, item.length)
      continue
    }
    if (item.content instanceof Y.ContentType) {
      if (putting(walk, item)) {
        putType(walk, item, into, index)
        index += 1
      }
      else if (anyPutIn(walk, typeOf(item))) {
        return false
      }
      continue
    }
    if (into instanceof Y.XmlText) {
      index += putRuns(walk, item, into, index)
    }
    else if (mine(walk, item)) {
      return false
    }
  }
  ;[...open.keys()].forEach(close)
  return true
}

function placeType(walk: Walk, item: Y.Item) {
  const into = intoOf(walk, item)
  into instanceof Y.XmlElement && attributesIn(walk, item, into)
  return placeIn(walk, typeOf(item), into as Y.AbstractType<unknown>)
}

interface Typing { walk: Omit<Walk, 'into'>, merged?: Y.Doc }

function typingOf(room: Y.Doc, words: Y.Doc, lost: DeleteSet): Typing {
  const now = Y.snapshot(room)
  const hidden = minus(overlap(below(shownOf(words), now.sv), now.ds), lost)
  const at = Y.snapshot(words)
  const shownWords = copyAt(words.gc ? copyOf(words) : words, Y.createSnapshot(union([at.ds, hidden]), at.sv))
  const held = Y.encodeStateAsUpdate(words, Y.encodeStateVector(room))
  const strangers = new Set(Y.decodeUpdate(held).structs.map(struct => struct.id.client))
  const unknown = anyDeleted(lost, id => id.clock >= Y.getState(room.store, id.client))
  const foreign = unknown || [...strangers].some(client => client !== words.clientID || Y.getState(room.store, client) > 0)
  const merged = foreign ? undefined : copyOf(room, held)
  return { walk: { shown: now.ds, lost, known: room, typed: words, words: shownWords, marks: new WeakMap() }, ...(merged && { merged }) }
}

function typeIn({ walk, merged }: Typing, into: Y.Doc, origin?: symbol) {
  let placed = false
  const typing = () => {
    placed = placeIn({ ...walk, into }, merged!.getXmlFragment(FRAGMENT) as Y.AbstractType<unknown>, into.getXmlFragment(FRAGMENT) as Y.AbstractType<unknown>)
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

function erasesNothingShown(after: Y.Doc, room: Y.Doc, merged: DeleteSet) {
  const before = Y.snapshot(room).ds
  const erased = minus(Y.snapshot(after).ds, before)
  const shownText = (id: Y.ID) => id.clock < Y.getState(room.store, id.client) && !Y.isDeleted(merged, id) && !((Y.getItem(after.store, id) as Y.Item).content instanceof Y.ContentFormat)
  return !anyDeleted(erased, shownText)
}

function namedFor(live: Y.Doc, own: Uint8Array, named: ReadonlySet<number>) {
  const added = Y.decodeUpdate(own).structs.filter(struct => struct.id.clock + struct.length > Y.getState(live.store, struct.id.client))
  return added.every(struct => struct.id.client === live.clientID || named.has(struct.id.client))
}

function worked(live: Y.Doc, room: Y.Doc, { words, lost, own }: Keeping, { fits, named }: KeepDeps) {
  if (pending(room) || (own && !namedFor(live, own, named))) {
    return undefined
  }
  const typing = typingOf(room, words, lost)
  const into = copyOf(room)
  into.clientID = live.clientID
  const typed = !!typing.merged && !pending(typing.merged) && typeIn(typing, into)
  const update = Y.encodeStateAsUpdate(into, Y.encodeStateVector(room))
  const placed = typed && !pending(into) && lands(into, update, room) && (!own || lands(into, own, live)) && erasesNothingShown(into, room, Y.snapshot(typing.merged!).ds) && fits(into)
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

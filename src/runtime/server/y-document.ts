// Turns stored HTML into a field's Yjs document, the same way on every server, and changes to it into edits of that document.
import * as Y from 'yjs'
import type { Node } from '@tiptap/pm/model'
import { prosemirrorToYXmlFragment, updateYFragment } from '@tiptap/y-tiptap'

export const FIELD = 'default'
const SEED_VERSION = 'cwa-yjs-seed:1:'

export function seedClientId(html: string) {
  let hash = 0x811C9DC5
  for (const char of SEED_VERSION + html) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  }
  return hash || 1
}

export function seedUpdate(html: string | null | undefined, content: Node, clientId = seedClientId(html || '')) {
  const doc = new Y.Doc()
  doc.clientID = clientId
  prosemirrorToYXmlFragment(content, doc.getXmlFragment(FIELD))
  return Y.encodeStateAsUpdate(doc)
}

type DeleteSet = ReturnType<typeof Y.createDeleteSet>
const [BASE, STORED] = [Symbol('base'), Symbol('stored')]

function unsavedIn(type: Y.XmlFragment | Y.XmlElement, removed: DeleteSet, found: string[] = []) {
  for (let item = type._start; item; item = item.right) {
    if (item.content instanceof Y.ContentType) {
      unsavedIn(item.content.type as Y.XmlElement, removed, found)
    }
    else if (item.content instanceof Y.ContentString && Y.isDeleted(removed, item.id)) {
      found.push(item.content.str)
    }
  }
  return found
}

function boundary(transaction: Y.Transaction, text: Y.XmlText, index: number) {
  let [left, right]: [Y.Item | null, Y.Item | null] = [null, text._start]
  for (let count = index; right && count > 0; [left, right] = [right, right.right]) {
    if (!right.deleted && right.countable) {
      count < right.length && Y.getItemCleanStart(transaction, Y.createID(right.id.client, right.id.clock + count))
      count -= right.length
    }
  }
  return left
}

function firstLive(left: Y.Item | null, text: Y.XmlText) {
  let item = left ? left.right : text._start
  while (item && (item.deleted || !item.countable)) {
    item = item.right
  }
  return item!
}

function place(transaction: Y.Transaction, text: Y.XmlText, left: Y.Item | null, part: string) {
  const doc = transaction.doc
  const right = left ? left.right : text._start
  const item = new Y.Item(Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)), left, left?.lastId ?? null, right, right?.id ?? null, text, null, new Y.ContentString(part))
  item.integrate(transaction, 0)
  Object.assign(text, { _searchMarker: [] })
  return item
}

function plain(text: Y.XmlText) {
  let found = ''
  for (let item = text._start; item; item = item.right) {
    found += !item.deleted && item.content instanceof Y.ContentString ? item.content.str : ''
  }
  return found
}

type Step = [-1 | 0 | 1, string]

function rotate(steps: Step[], from: number, end: number, left: boolean) {
  const [kind, kept] = [steps[from]![0], left ? steps[from - 1]![1] : steps[end]![1]]
  const run = steps.slice(from, end)
  return left
    ? steps.splice(from - 1, run.length + 1, [kind, kept], ...run.slice(0, -1), [0, kept])
    : steps.splice(from, run.length + 1, [0, kept], ...run.slice(1), [kind, kept])
}

function idsOf(text: Y.XmlText) {
  const ids: Y.ID[] = []
  for (let item = text._start; item; item = item.right) {
    if (!item.deleted && item.content instanceof Y.ContentString) {
      ids.push(...Array.from(item.content.str, (_, offset) => Y.createID(item!.id.client, item!.id.clock + offset)))
    }
  }
  return ids
}

function wordDiff(before: string, after: string, together: (at: number) => boolean) {
  const [one, two] = [before.match(/\s+|\S+/g) ?? [], after.match(/\s+|\S+/g) ?? []]
  const common = Array.from({ length: one.length + 1 }, () => Array.from<number>({ length: two.length + 1 }).fill(0))
  for (let i = one.length - 1; i >= 0; i--) {
    for (let j = two.length - 1; j >= 0; j--) {
      common[i]![j] = one[i] === two[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!)
    }
  }
  const steps: Step[] = []
  let [i, j] = [0, 0]
  while (i < one.length || j < two.length) {
    if (i < one.length && j < two.length && one[i] === two[j]) {
      steps.push([0, one[i]!])
      i++
      j++
    }
    else if (i < one.length && (j === two.length || common[i + 1]![j]! >= common[i]![j + 1]!)) {
      steps.push([-1, one[i++]!])
    }
    else {
      steps.push([1, two[j++]!])
    }
  }
  const offsetOf = (index: number) => steps.slice(0, index).reduce((sum, [kind, part]) => sum + (kind <= 0 ? part.length : 0), 0)
  const joins = (from: number, end: number) => {
    let [at, found] = [offsetOf(from), 0]
    for (let index = from; index < end; index++) {
      found += index > from && together(at) ? 1 : 0
      at += steps[index]![1].length
    }
    return found
  }
  for (let index = 0; index < steps.length; index++) {
    const kind = steps[index]![0]
    if (!kind || (index && steps[index - 1]![0] === kind)) {
      continue
    }
    let [from, end] = [index, index]
    while (end < steps.length && steps[end]![0] === kind) {
      end++
    }
    for (; from > 0 && steps[from - 1]![0] === 0 && steps[from - 1]![1] === steps[end - 1]![1]; from--, end--) {
      rotate(steps, from, end, true)
    }
    let [best, score, shifts] = [0, kind < 0 ? joins(from, end) : 0, 0]
    for (; kind < 0 && end < steps.length && steps[end]![0] === 0 && steps[end]![1] === steps[from]![1]; from++, end++) {
      rotate(steps, from, end, false)
      shifts++
      if (joins(from + 1, end + 1) > score) {
        [best, score] = [shifts, joins(from + 1, end + 1)]
      }
    }
    for (; shifts > best; shifts--, from--, end--) {
      rotate(steps, from, end, true)
    }
    index = end - 1
  }
  return steps
}

function byWords(text: Y.XmlText) {
  let removing: [number, number] = [0, 0]
  Object.assign(text, {
    delete: (index: number, length: number) => {
      removing = [index, length]
    },
    insert: (index: number, inserted: string) => {
      const [at, length] = removing[0] === index ? removing : [index, 0]
      removing = [0, 0]
      const old = plain(text)
      const ids = idsOf(text)
      const joined = (offset: number) => ids[offset - 1]?.client === ids[offset]?.client && ids[offset - 1]!.clock + 1 === ids[offset]!.clock
      const start = old.slice(0, at).search(/\s*\S*$/)
      const end = at + length + (old.slice(at + length).match(/^\S*/)?.[0].length ?? 0)
      text.doc!.transact((transaction) => {
        let [position, after] = [start, undefined as Y.Item | null | undefined]
        for (const [kind, part] of wordDiff(old.slice(start, end), old.slice(start, at) + inserted + old.slice(at + length, end), offset => joined(start + offset))) {
          if (kind < 0) {
            after = after === undefined ? firstLive(boundary(transaction, text, position), text).left : after
            Y.XmlText.prototype.delete.call(text, position, part.length)
          }
          else if (kind > 0) {
            after = place(transaction, text, after === undefined ? boundary(transaction, text, position) : after, part)
            position += part.length
          }
          else {
            [position, after] = [position + part.length, undefined]
          }
        }
      })
    },
  })
}

function textsIn(type: Y.XmlFragment | Y.XmlElement): Y.XmlText[] {
  return type.toArray().flatMap(child => child instanceof Y.XmlText ? [child] : child instanceof Y.XmlElement ? textsIn(child) : [])
}

function varUint(number: number, out: number[]) {
  for (; number > 127; number = Math.floor(number / 128)) {
    out.push(128 | (number & 127))
  }
  out.push(number)
}

function withDeletes(doc: Y.Doc, since: Uint8Array, deletes: DeleteSet) {
  const all = Y.encodeStateAsUpdate(doc, since)
  const ownDeletes = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc)).length - 1
  const out: number[] = []
  varUint(deletes.clients.size, out)
  for (const [client, ranges] of deletes.clients) {
    varUint(client, out)
    varUint(ranges.length, out)
    ;(ranges as { clock: number, len: number }[]).forEach(({ clock, len }) => (varUint(clock, out), varUint(len, out)))
  }
  return new Uint8Array([...all.subarray(0, all.length - ownDeletes), ...out])
}

export function outsideEdit(doc: Y.Doc, replaced: Node, stored: Node) {
  const since = Y.encodeStateVector(doc)
  const fork = new Y.Doc({ gc: false })
  Y.applyUpdate(fork, Y.encodeStateAsUpdate(doc))
  Object.assign(fork.store, { pendingStructs: null, pendingDs: null })
  const fragment = fork.getXmlFragment(FIELD)
  const meta = () => ({ mapping: new Map(), isOMark: new Map() })
  const deletes = new Map<unknown, DeleteSet>()
  fork.on('afterTransaction', (transaction: Y.Transaction) => deletes.set(transaction.origin, transaction.deleteSet))
  textsIn(fragment).forEach(byWords)
  fork.transact(() => updateYFragment(fork, fragment, replaced, meta()), BASE)
  const removed = deletes.get(BASE) ?? Y.createDeleteSet()
  const unsaved = fragment.toArray().flatMap(node => node instanceof Y.XmlElement && node._item ? [[node._item.id, unsavedIn(node, removed)] as const] : []).filter(([, texts]) => texts.length)
  const baseInserts = Y.createDeleteSet()
  const inserted = Y.decodeStateVector(Y.encodeStateVector(fork)).get(fork.clientID)
  inserted && baseInserts.clients.set(fork.clientID, [{ clock: 0, len: inserted }] as never)
  fork.transact(() => updateYFragment(fork, fragment, stored, meta()), STORED)
  const result = new Y.Doc({ gc: false })
  Y.applyUpdate(result, Y.encodeStateAsUpdate(doc))
  Y.applyUpdate(result, withDeletes(fork, since, Y.mergeDeleteSets([deletes.get(STORED) ?? Y.createDeleteSet(), baseInserts])))
  const top = result.getXmlFragment(FIELD)
  result.transact(() => {
    for (const [id, texts] of unsaved.toReversed()) {
      let index = 0
      for (let item = top._start; item && !(item.id.client === id.client && item.id.clock === id.clock); item = item.right) {
        index += item.deleted ? 0 : 1
      }
      if (Y.isDeleted(Y.createDeleteSetFromStructStore(result.store), id)) {
        const kept = new Y.XmlElement('paragraph')
        kept.insert(0, [new Y.XmlText(texts.join(''))])
        top.insert(index, [kept])
      }
    }
  })
  const edit = Y.encodeStateAsUpdate(result, since)
  fork.destroy()
  result.destroy()
  return edit
}

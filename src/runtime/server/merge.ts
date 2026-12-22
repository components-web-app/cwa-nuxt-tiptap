// Merges a change made outside into a text: from the document it replaced to the one it stored, onto the document as it is now.
import { Fragment } from '@tiptap/pm/model'
import type { Mark, Node } from '@tiptap/pm/model'
import { insertPoint, Transform } from '@tiptap/pm/transform'
import type { Mapping } from '@tiptap/pm/transform'

interface Change { from: number, to: number, content: Fragment, inline: boolean, trim?: boolean }
interface Retype { at: number, node: Node }
interface Remark { from: number, to: number, marks: readonly Mark[] }
interface Diff { changes: Change[], retypes: Retype[], remarks: Remark[] }

interface Token { key: string, from: number, to: number, word: number, space: number, marks: readonly Mark[] | undefined }

const sameMarks = (one: readonly Mark[], other: readonly Mark[]) => one.length === other.length && one.every(mark => mark.isInSet(other))

function tokensOf(block: Node, start: number) {
  const chars: { key: string, pos: number, marks: readonly Mark[] }[] = []
  block.forEach((child, offset) => {
    for (let index = 0; index < (child.isText ? child.text!.length : 1); index++) {
      chars.push({ key: child.isText ? child.text![index]! : `\uFFFC${child.type.name}${JSON.stringify(child.attrs)}\uFFFC`, pos: start + offset + index, marks: child.marks })
    }
  })
  const text = ` ${chars.map(char => char.key.length > 1 ? '\uFFFC' : char.key).join('')}`
  return [...text.matchAll(/\s*\S+|\s+/g)].map((match): Token => {
    const [first, end] = [Math.max(match.index - 1, 0), match.index - 1 + match[0].length]
    const real = chars.slice(first, end)
    const space = real.findIndex(char => !/^\s$/.test(char.key))
    const word = real.slice(space < 0 ? real.length : space)
    const marks = word.every(char => sameMarks(char.marks, word[0]!.marks)) ? word[0]?.marks ?? [] : undefined
    return { key: ` ${real.map(char => char.key).join('').trimStart()}`, from: real[0]?.pos ?? start, to: (real.at(-1)?.pos ?? start - 1) + 1, word: word[0]?.pos ?? start, space: space < 0 ? real.length : space, marks }
  })
}

function lcs<T>(one: T[], other: T[], same: (a: T, b: T) => boolean) {
  const table = Array.from({ length: one.length + 1 }, () => Array.from<number>({ length: other.length + 1 }).fill(0))
  for (let i = one.length - 1; i >= 0; i--) {
    for (let j = other.length - 1; j >= 0; j--) {
      table[i]![j] = same(one[i]!, other[j]!) ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const pairs: [number, number][] = []
  for (let [i, j] = [0, 0]; i < one.length && j < other.length;) {
    if (same(one[i]!, other[j]!)) {
      pairs.push([i++, j++])
    }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      i++
    }
    else {
      j++
    }
  }
  return pairs
}

function diffInline(one: Node, oneStart: number, other: Node, otherStart: number, diff: Diff) {
  const [mine, theirs] = [tokensOf(one, oneStart), tokensOf(other, otherStart)]
  const [oneEnd, otherEnd] = [oneStart + one.content.size, otherStart + other.content.size]
  let [i, j] = [0, 0]
  for (const [pi, pj] of [...lcs(mine, theirs, (a, b) => a.key === b.key), [mine.length, theirs.length] as [number, number]]) {
    const [a, b] = [mine[pi], theirs[pj]]
    if (pi > i || pj > j) {
      const from = mine[i]?.from ?? oneEnd
      const to = pi > i ? mine[pi - 1]!.to : from
      const cutFrom = (theirs[j]?.from ?? otherEnd) - otherStart
      const cutTo = (pj > j ? theirs[pj - 1]!.to : cutFrom + otherStart) - otherStart + (b && a && b.space > a.space ? b.space : 0)
      diff.changes.push({ from, to, content: other.content.cut(cutFrom, cutTo), inline: true, trim: from === oneStart && !/^\s/.test(other.textContent) })
    }
    if (a && b && !(a.marks && b.marks && sameMarks(a.marks, b.marks))) {
      a.marks && b.marks
        ? diff.remarks.push({ from: a.word, to: a.to, marks: b.marks })
        : diff.changes.push({ from: a.word, to: a.to, content: other.content.cut(b.word - otherStart, b.to - otherStart), inline: true })
    }
    [i, j] = [pi + 1, pj + 1]
  }
}

const words = (node: Node) => new Set(node.textBetween(0, node.content.size, ' ', ' ').match(/\S+/g) ?? [])

function alike(one: Node, other: Node) {
  if (one.isTextblock !== other.isTextblock || (!one.isTextblock && (one.type !== other.type || JSON.stringify(one.attrs) !== JSON.stringify(other.attrs)))) {
    return false
  }
  const [mine, theirs] = [words(one), words(other)]
  return (!mine.size && !theirs.size) || [...mine].some(word => theirs.has(word))
}

function diffBlocks(one: Node, oneStart: number, other: Node, otherStart: number, diff: Diff) {
  const [mine, theirs] = [[] as [Node, number][], [] as [Node, number][]]
  one.forEach((child, offset) => mine.push([child, oneStart + offset]))
  other.forEach((child, offset) => theirs.push([child, otherStart + offset]))
  const equal = lcs(mine, theirs, ([a], [b]) => a.eq(b))
  let [i, j] = [0, 0]
  for (const [pi, pj] of [...equal, [mine.length, theirs.length] as [number, number]]) {
    const [gapMine, gapTheirs] = [mine.slice(i, pi), theirs.slice(j, pj)]
    const similar = lcs(gapMine, gapTheirs, ([a], [b]) => alike(a, b))
    let [k, l] = [0, 0]
    for (const [pk, pl] of [...similar, [gapMine.length, gapTheirs.length] as [number, number]]) {
      if (pk > k || pl > l) {
        const from = gapMine[k]?.[1] ?? (mine[pi]?.[1] ?? oneStart + one.content.size)
        const to = pk > k ? gapMine[pk - 1]![1] + gapMine[pk - 1]![0].nodeSize : from
        diff.changes.push({ from, to, content: Fragment.fromArray(gapTheirs.slice(l, pl).map(([node]) => node)), inline: false })
      }
      const [a, b] = [gapMine[pk], gapTheirs[pl]]
      if (a && b) {
        if (a[0].isTextblock) {
          (a[0].type !== b[0].type || JSON.stringify(a[0].attrs) !== JSON.stringify(b[0].attrs)) && diff.retypes.push({ at: a[1], node: b[0] })
          diffInline(a[0], a[1] + 1, b[0], b[1] + 1, diff)
        }
        else {
          diffBlocks(a[0], a[1] + 1, b[0], b[1] + 1, diff)
        }
      }
      [k, l] = [pk + 1, pl + 1]
    }
    [i, j] = [pi + 1, pj + 1]
  }
}

function diffOf(one: Node, other: Node) {
  const diff: Diff = { changes: [], retypes: [], remarks: [] }
  diffBlocks(one, 0, other, 0, diff)
  return diff
}

function inside(changes: Change[], within: Change) {
  return changes.filter(change => change.content.size && change.from >= within.from && change.to <= within.to)
}

function lostIn(changes: Change[], within: Change) {
  return inside(changes, within).filter(change => change.to > change.from || (change.from > within.from && change.to < within.to))
}

function rescued(base: Node, inside: Change[]) {
  const schema = base.type.schema
  return inside.flatMap(change => change.inline
    ? [change.content]
    : (() => {
        const found: Fragment[] = []
        change.content.descendants(node => node.isTextblock ? (found.push(node.content), false) : true)
        return found
      })()).map((content) => {
    const parts: Node[] = []
    content.forEach((node) => {
      const text = node.isText ? node.text!.trim() : ''
      if (node.isText && !text) {
        return
      }
      parts.length && parts.push(schema.text(' '))
      parts.push(node.isText ? schema.text(text, node.marks) : node)
    })
    return parts
  }).filter(parts => parts.length).map(parts => schema.nodes.paragraph!.create(null, parts))
}

export function mergeDocuments(base: Node, stored: Node, current: Node) {
  const [mine, theirs] = [diffOf(base, current), diffOf(base, stored)]
  const ours = new Transform(base)
  for (const change of [...mine.changes].sort((one, other) => other.from - one.from)) {
    ours.replaceWith(change.from, change.to, change.content)
  }
  const mapping: Mapping = ours.mapping
  const tr = new Transform(current)
  const map = (pos: number, assoc = 1) => mapping.map(pos, assoc)
  const steps = [
    ...theirs.changes.map(change => ({ at: change.to, run: () => {
      if (change.inline) {
        const cuts = [change.from, ...inside(mine.changes, change).flatMap(other => [other.from, other.to]), change.to]
        for (let index = cuts.length - 2; index >= 0; index -= 2) {
          const [from, to] = [map(cuts[index]!, 1), map(cuts[index + 1]!, -1)]
          from < to && tr.delete(from, to)
        }
        tr.insert(map(change.from, 1), change.content)
        const $at = tr.doc.resolve(map(change.from, 1))
        const leading = change.trim && $at.parent.isTextblock ? $at.parent.textContent.match(/^\s+/)?.[0].length ?? 0 : 0
        leading && $at.parent.firstChild?.isText && tr.delete($at.start(), $at.start() + leading)
        return
      }
      const [from, to] = [map(change.from, 1), map(change.to, -1)]
      tr.replaceWith(from, Math.max(from, to), change.content)
      const saved = rescued(base, lostIn(mine.changes, change))
      if (saved.length) {
        const at = insertPoint(tr.doc, from + change.content.size, saved[0]!.type) ?? tr.doc.content.size
        tr.insert(at, saved)
      }
    } })),
    ...theirs.retypes.map(retype => ({ at: retype.at + 1, run: () => {
      const at = map(retype.at, 1)
      const node = tr.doc.nodeAt(at)
      node?.isTextblock && tr.doc.resolve(at).parent.canReplaceWith(tr.doc.resolve(at).index(), tr.doc.resolve(at).index() + 1, retype.node.type) && tr.setNodeMarkup(at, retype.node.type, retype.node.attrs)
    } })),
    ...theirs.remarks.map(remark => ({ at: remark.to, run: () => {
      const [from, to] = [map(remark.from, 1), map(remark.to, -1)]
      if (from < to) {
        tr.removeMark(from, to)
        remark.marks.forEach(mark => tr.addMark(from, to, mark))
      }
    } })),
  ]
  steps.sort((one, other) => other.at - one.at).forEach(step => step.run())
  return tr
}

export function textHunks(before: string, after: string) {
  const tokens = (text: string) => [...` ${text}`.matchAll(/\s*\S+|\s+/g)].map(match => ({ key: match[0].trimStart(), from: Math.max(match.index - 1, 0), to: match.index - 1 + match[0].length }))
  const [mine, theirs] = [tokens(before), tokens(after)]
  const hunks: { from: number, to: number, text: string }[] = []
  let [i, j] = [0, 0]
  for (const [pi, pj] of [...lcs(mine, theirs, (a, b) => a.key === b.key && (a.from > 0) === (b.from > 0)), [mine.length, theirs.length] as [number, number]]) {
    if (pi > i || pj > j) {
      const from = mine[i]?.from ?? before.length
      const [cutFrom, cutTo] = [theirs[j]?.from ?? after.length, pj > j ? theirs[pj - 1]!.to : theirs[j]?.from ?? after.length]
      hunks.push({ from, to: pi > i ? mine[pi - 1]!.to : from, text: after.slice(cutFrom, cutTo) })
    }
    [i, j] = [pi + 1, pj + 1]
  }
  return hunks
}

import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { texts } from '../../../../test/utils/ops-core'
import { seedRandom } from '../../../../test/utils/seeded-random'
import { copyOf } from '../../co-editing/copy'
import { newClientId } from '../access/grants'
import { KEYS_FROM } from './fork'
import { keysOnto } from './keys-onto'
import { seedClientId } from './y-document'

const LIVE = 'White, downy rinds are there to be eaten.'
const CARET = 33
const HELD = ' deuek16 de'

function roomOf(html: string) {
  const room = new Y.Doc({ gc: false })
  room.transact(() => texts.replace(room, html))
  return room
}

function ontoDeleting(room: Y.Doc, client: number, clock: number, len: number) {
  const ds = Y.createDeleteSet()
  ds.clients.set(client, [{ clock, len } as never])
  return Y.encodeSnapshot(Y.createSnapshot(ds, Y.decodeStateVector(Y.encodeStateVector(room))))
}

const paragraph = (text: string) => `<p>${text}</p>`
const textOf = (doc: Y.Doc) => String(texts.toHtml(doc)).replace(/<\/?p>/g, '')

function seeded(text: string) {
  const room = new Y.Doc({ gc: false })
  room.clientID = seedClientId(paragraph(text))
  room.transact(() => texts.replace(room, paragraph(text)))
  return room
}

function replicaOf(doc: Y.Doc, clientId: number) {
  const replica = copyOf(doc)
  replica.clientID = clientId
  return replica
}

function typeAt(doc: Y.Doc, at: number, words: string, sent: (update: Uint8Array) => void = () => {}) {
  for (const key of words) {
    const before = Y.encodeStateVector(doc)
    const text = textOf(doc)
    doc.transact(() => texts.replace(doc, paragraph(`${text.slice(0, at)}${key}${text.slice(at)}`)))
    at++
    sent(Y.encodeStateAsUpdate(doc, before))
  }
  return at
}

const after = (doc: Y.Doc, words: string) => textOf(doc).indexOf(words) + words.length

function applyAll(docs: Y.Doc[], updates: Uint8Array[]) {
  docs.forEach(doc => updates.forEach(update => Y.applyUpdate(doc, update)))
}

const writersOf = (update: Uint8Array) => Y.decodeUpdate(update).structs.map(struct => struct.id.client)

function keptInto(room: Y.Doc, onto: Uint8Array, held: string) {
  const keys = keysOnto(room, onto, paragraph(held), texts)
  return typeof keys === 'object' ? keys.update : undefined
}

describe('keysOnto', () => {
  test('a text the keys were typed onto that deletes far past what the room holds of a client is not the room\'s, and is turned down at once', () => {
    const room = roomOf('<p>Start</p>')
    const started = performance.now()
    expect(keysOnto(room, ontoDeleting(room, 4242, 0, 2 ** 31), '<p>Start mine</p>', texts)).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test.each([1, 2, 3, 4, 5])('keys held at a caret where someone has since typed a word starting with the letter after it go in before that word, never inside it, whatever editor ID they were issued (seed %i)', (seed) => {
    seedRandom(seed)
    const room = seeded(LIVE)
    const onto = Y.encodeSnapshot(Y.snapshot(room))
    const ids = [2 ** 52, newClientId(), newClientId(), Number.MAX_SAFE_INTEGER]
    const held = `${LIVE.slice(0, CARET)}${seed}${HELD}${LIVE.slice(CARET)}`
    const placed = ids.map((id) => {
      const now = copyOf(room)
      typeAt(replicaOf(now, id), CARET, ' deuekx0 deuekx1', update => Y.applyUpdate(now, update))
      return textOf(copyOf(now, keptInto(now, onto, held)!))
    })

    expect(new Set(placed)).toEqual(new Set([`White, downy rinds are there to b${seed}${HELD} deuekx0 deuekx1e eaten.`]))
  })

  test('the copy the keys are typed in writes under an editor ID below every one a window is issued and above every one an op\'s edit draws, the same for the same text and keys', () => {
    const room = seeded(LIVE)
    const onto = Y.encodeSnapshot(Y.snapshot(room))
    const helds = Array.from({ length: 40 }, (_, index) => `${LIVE.slice(0, CARET)}${index}${HELD}${LIVE.slice(CARET)}`)
    const firsts = helds.map(held => writersOf(keptInto(room, onto, held)!))
    const agains = helds.map(held => writersOf(keptInto(room, onto, held)!))
    const lowestIssued = Math.min(...Array.from({ length: 200 }, () => newClientId()))
    const written = firsts.flat()

    expect([Math.max(...written) < lowestIssued, Math.min(...written) >= KEYS_FROM, agains]).toEqual([true, true, firsts])
  })

  test.each(Array.from({ length: 16 }, (_, index) => index + 1))('keys held at a caret, put onto a text two others typed into before, while and after it was taken, one key at a time and with letters that repeat the next one, leave every copy the same and each person\'s words whole once every copy has every change, in any order (seed %i)', (seed) => {
    seedRandom(seed)
    const room = seeded(LIVE)
    const [a, c, viewer] = [replicaOf(room, newClientId()), replicaOf(room, newClientId()), replicaOf(room, newClientId())]
    const everyone = [room, a, c, viewer]
    const othersThan = (from: Y.Doc) => everyone.filter(doc => doc !== from)
    const share = (from: Y.Doc) => (update: Uint8Array) => applyAll(othersThan(from), [update])
    const stage = seed % 3
    let ontoAt = stage === 0 ? Y.encodeSnapshot(Y.snapshot(room)) : undefined
    const at = typeAt(a, CARET, ' de', share(a))
    ontoAt ??= stage === 1 ? Y.encodeSnapshot(Y.snapshot(room)) : undefined
    typeAt(a, at, 'uekx0', share(a))
    typeAt(c, 7, 'ddowny ', share(c))
    const onto = ontoAt ?? Y.encodeSnapshot(Y.snapshot(room))
    const typedOnto = textOf(Y.createDocFromSnapshot(room, Y.decodeSnapshot(onto), new Y.Doc({ gc: false })))
    const caret = typedOnto.indexOf('to b') + 4
    const update = keptInto(copyOf(room), onto, `${typedOnto.slice(0, caret)}${seed}${HELD}${typedOnto.slice(caret)}`)!
    const order = [room, a, c, viewer].sort(() => Math.random() - 0.5)
    applyAll(order.slice(0, 2), [update])
    const aLate: Uint8Array[] = []
    const cLate: Uint8Array[] = []
    typeAt(a, after(a, 'deuekx0'), ' deuekx1', next => aLate.push(next))
    typeAt(c, after(c, 'ddowny '), 'eeaten ', next => cLate.push(next))
    applyAll(order.slice(2), [update])
    applyAll(everyone, [...aLate, ...cLate])
    const states = everyone.map(doc => Y.encodeStateAsUpdate(doc))
    applyAll(everyone, [Y.mergeUpdates(states)])
    const final = textOf(room)
    const whole = [' deuekx0 deuekx1', 'ddowny eeaten ', `${seed}${HELD}`].map(words => final.includes(words))

    expect([new Set(everyone.map(textOf)).size, whole]).toEqual([1, [true, true, true]])
  })
})

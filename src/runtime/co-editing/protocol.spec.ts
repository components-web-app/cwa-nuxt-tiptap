import { describe, expect, test } from 'vitest'
import { decodeMessage, encodeMessage } from './protocol'
import type { Hop, Messages } from './protocol'

const bytes = (...values: number[]) => new Uint8Array(values)
const ROOM = 'example.com/_api/component/html_contents/1#html@0'

const samples: { [H in Hop]: Messages[H][] } = {
  fromWindow: [
    { type: 'locked', opId: 'op-1', sv: bytes(1, 2), seen: bytes(4) },
    { type: 'start', opId: 'op-1', op: { kind: 'publish', iri: '/_api/component/html_contents/1', targetIri: '/_api/component/html_contents/1-draft', at: '2026-12-25T00:00:00Z' } },
    { type: 'start', opId: 'op-2', op: { kind: 'delete', iri: '/_api/component/html_contents/1-draft', targetIri: '/_api/component/html_contents/1-draft' } },
    { type: 'start', opId: 'op-3', op: { kind: 'restore', iri: '/_api/component/html_contents/1', targetIri: '/_api/component/html_contents/1' } },
    { type: 'done', opId: 'op-1', ok: false },
    { type: 'hello' },
    { type: 'refresh' },
  ],
  toWindow: [
    { type: 'lock', opId: 'op-1', until: 1_800_000_000_000 },
    { type: 'unlock', opId: 'op-1', ops: 3, changed: true, sv: bytes(4), edit: bytes(5, 6), base: bytes(0, 255), takeOut: bytes(8), prior: bytes(7) },
    { type: 'unlock', opId: 'op-1', ops: 4, changed: false, sv: bytes(4), edit: bytes(), base: bytes(1), takeOut: bytes(8), prior: bytes(2), notice: 'Restored by Ann' },
    { type: 'hello', gen: 0, ops: 3, base: bytes(9) },
    { type: 'hello', gen: 1, ops: 5, base: bytes(9), notice: 'Published by Ann' },
    { type: 'unlock', opId: 'op-1', ops: 4, changed: true, sv: bytes(4), edit: bytes(5), base: bytes(1), takeOut: bytes(8), prior: bytes(2), notice: 'Deleted by Ann', deleted: true },
    { type: 'hello', gen: 1, ops: 5, base: bytes(9), notice: 'Published by Ann', noticeOp: 'op-5', deletes: [{ ops: 3, opId: 'op-3' }, { ops: 4, opId: 'op-4', notice: 'Deleted by Ann', saved: bytes(2), removed: bytes(3) }], ran: [{ ops: 5, saved: bytes(4), removed: bytes(5) }] },
    { type: 'lineage', gen: 2 },
    { type: 'go', opId: 'op-1' },
    { type: 'fail', opId: 'op-1', reason: 'timeout' },
    { type: 'saved', base: bytes(3, 4) },
  ],
  op: [
    { type: 'owner', term: 7, server: 'server-a' },
    { type: 'typed', term: 7, server: 'server-b', conn: 'conn-1', room: ROOM, user: '/_api/users/1', seq: 3, credit: bytes(5, 6), erased: bytes(7) },
    { type: 'saved', term: 7, room: ROOM, version: 12, snapshot: bytes(9, 8, 7) },
    { type: 'lock', term: 7, opId: 'op-1', room: ROOM, until: 1_800_000_000_000 },
    { type: 'ack', term: 7, opId: 'op-1', server: 'server-b', conns: ['conn-1', 'conn-2'], sv: bytes(3), seen: bytes(5) },
    { type: 'ack', term: 7, opId: 'op-1', server: 'server-c', conns: [], sv: bytes(), seen: bytes() },
    { type: 'cut', term: 7, opId: 'op-1', conns: ['conn-2'] },
    { type: 'gone', term: 7 },
    { type: 'unlock', term: 7, opId: 'op-1', room: ROOM, ops: 3, changed: false, sv: bytes(4), edit: bytes(5), base: bytes(6), takeOut: bytes(8), prior: bytes(7) },
    { type: 'unlock', term: 7, opId: 'op-1', room: ROOM, ops: 3, changed: true, sv: bytes(4), edit: bytes(5), base: bytes(6), takeOut: bytes(8), prior: bytes(7), notice: 'Restored by Ann' },
    { type: 'start', term: 7, server: 'server-b', conn: 'conn-1', person: 'p-1', user: '/_api/users/1', opId: 'op-1', op: { kind: 'restore', iri: '/_api/component/html_contents/1', targetIri: '/_api/component/html_contents/1' } },
    { type: 'go', term: 7, opId: 'op-1' },
    { type: 'fail', term: 7, opId: 'op-1', reason: 'busy' },
    { type: 'done', term: 7, server: 'server-a', opId: 'op-1', ok: true, person: 'p-1' },
    { type: 'refused', term: 7, server: 'server-a', conn: 'conn-1', room: ROOM, clientIds: [12, 3_000_000_000], undo: new Uint8Array([0, 0]), seen: new Uint8Array([1]), change: new Uint8Array([2]), copies: [12, 0, 3, 99, 4], why: 'refused' },
    { type: 'refused', term: 7, server: 'server-a', conn: 'conn-1', room: ROOM, clientIds: [12], undo: new Uint8Array([0, 0]), seen: new Uint8Array([1]), change: new Uint8Array([2]), copies: [] },
    { type: 'here', term: 7, server: 'server-b', conns: { 'conn-1': ROOM } },
    { type: 'left', term: 7, server: 'server-b', conn: 'conn-1', room: ROOM, update: bytes(3, 1) },
    { type: 'refresh', term: 7, server: 'server-a', iri: '/_api/component/html_contents/1' },
    { type: 'ask', term: 7, id: 'a-1', server: 'server-b', conn: 'conn-1', room: ROOM },
    { type: 'hello', term: 7, id: 'a-1', gen: 0, ops: 3, base: bytes(9), holds: bytes(8) },
    { type: 'hello', term: 7, id: 'a-1', gen: 0, ops: 3, base: bytes(9), holds: bytes(8), notice: 'Published by Ann' },
    { type: 'unlock', term: 7, opId: 'op-1', room: ROOM, ops: 3, changed: true, sv: bytes(4), edit: bytes(5), base: bytes(6), takeOut: bytes(8), prior: bytes(7), notice: 'Deleted by Ann', deleted: true },
    { type: 'hello', term: 7, id: 'a-1', gen: 0, ops: 3, base: bytes(9), holds: bytes(8), notice: 'Deleted by Ann', noticeOp: 'op-2', deletes: [{ ops: 2, opId: 'op-2', notice: 'Deleted by Ann' }], ran: [{ ops: 3, saved: bytes(4), removed: bytes(5) }] },
    { type: 'lineage', term: 7, room: ROOM, gen: 1 },
  ],
  relay: [
    { type: 'write', term: 7, id: 'w-1', server: 'server-a', conn: 'conn-1', kind: 'write', iri: '/_api/component/html_contents/1', published: true, ifMatch: '"3"', background: false, body: { html: '<p>A</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'h', version: 2 } } }, contributors: ['/_api/users/1', '/_api/users/2'] },
    { type: 'write', term: 7, id: 'w-2', server: 'server-a', conn: 'conn-1', kind: 'read', iri: '/_api/component/html_contents/1', background: true },
    { type: 'write', term: 7, id: 'w-3', server: 'server-a', conn: 'conn-1', kind: 'writeRow', iri: '/_api/component/html_contents/1', row: '/_api/_/collaboration_states/4', ifMatch: '"2"', background: true, body: { state: 'AQID', htmlHash: 'h' } },
    { type: 'write', term: 7, id: 'w-4', server: 'server-a', conn: 'conn-1', kind: 'history', iri: '/_api/component/html_contents/1', background: true },
    { type: 'written', id: 'w-1', status: 200, etag: '"4"', body: { '@id': '/_api/component/html_contents/1' } },
    { type: 'written', id: 'w-2', status: 0 },
  ],
}

const cases = (Object.entries(samples) as [Hop, Messages[Hop][]][]).flatMap(([hop, messages]) => messages.map(message => [hop, message.type, message] as const))

describe('the messages between window, relay and owner', () => {
  test.each(cases)('on the %s hop, %s comes back as it was sent', (hop, _type, message) => {
    expect(decodeMessage(hop, encodeMessage(hop, message))).toEqual(message)
  })

  test('Yjs bytes cross as base64 text, never as a list of numbers', () => {
    const text = encodeMessage('op', { type: 'left', term: 1, server: 's', conn: 'c', room: ROOM, update: bytes(251, 255, 0) })

    expect(JSON.parse(text).update).toBe('+/8A')
  })

  test('every byte value, and an update too long to pass as one argument list, come back whole', () => {
    const every = Uint8Array.from({ length: 256 }, (_, index) => index)
    const long = Uint8Array.from({ length: 300_000 }, (_, index) => (index * 7) % 256)

    const back = (update: Uint8Array) => (decodeMessage('op', encodeMessage('op', { type: 'left', term: 1, server: 's', conn: 'c', room: ROOM, update })) as { update: Uint8Array }).update

    expect([back(every), back(long)]).toEqual([every, long])
  })

  test('an unlock carries its take-out', () => {
    const toWindow = { type: 'unlock', opId: 'o', ops: 1, changed: true, sv: bytes(1), edit: bytes(2), base: bytes(3), takeOut: bytes(4, 5), prior: bytes(6) } as const
    const op = { ...toWindow, term: 1, room: ROOM }

    expect([decodeMessage('toWindow', encodeMessage('toWindow', toWindow)), decodeMessage('op', encodeMessage('op', op))]).toEqual([toWindow, op])
  })

  test('a field the message does not have is left out of what is decoded', () => {
    expect(decodeMessage('op', JSON.stringify({ type: 'go', term: 1, opId: 'o', cookie: 'secret' }))).toEqual({ type: 'go', term: 1, opId: 'o' })
  })

  test.each([
    ['text that is not JSON', 'op', '{"type":'],
    ['JSON that is not an object', 'op', '["go"]'],
    ['an unknown type', 'op', { type: 'busy', term: 1 }],
    ['a type of another hop', 'op', { type: 'write', term: 1, id: 'w', server: 's', conn: 'c', iri: '/a', kind: 'write', background: false }],
    ['a window\'s lock with no time limit', 'toWindow', { type: 'lock', opId: 'o' }],
    ['a missing term', 'op', { type: 'go', opId: 'o' }],
    ['a term that is text', 'op', { type: 'go', term: '1', opId: 'o' }],
    ['a negative term', 'op', { type: 'go', term: -1, opId: 'o' }],
    ['a term that is not whole', 'op', { type: 'go', term: 1.5, opId: 'o' }],
    ['an empty opId', 'op', { type: 'go', term: 1, opId: '' }],
    ['bytes that are not base64', 'op', { type: 'left', term: 1, server: 's', conn: 'c', room: ROOM, update: 'AQ*D' }],
    ['base64 of a wrong length', 'op', { type: 'left', term: 1, server: 's', conn: 'c', room: ROOM, update: 'AQI' }],
    ['a list of connections holding a number', 'op', { type: 'cut', term: 1, opId: 'o', conns: ['c', 2] }],
    ['an unlock with no edit', 'op', { type: 'unlock', term: 1, opId: 'o', room: ROOM, ops: 1, changed: true, sv: 'AA==', base: 'AA==', takeOut: 'AA==', prior: 'AA==' }],
    ['an unlock whose op count is text', 'toWindow', { type: 'unlock', opId: 'o', ops: 'one', changed: true, sv: 'AA==', edit: 'AA==', base: 'AA==', takeOut: 'AA==', prior: 'AA==' }],
    ['an unlock that doesn\'t say whether its op changed the text', 'toWindow', { type: 'unlock', opId: 'o', ops: 1, sv: 'AA==', edit: 'AA==', base: 'AA==', takeOut: 'AA==', prior: 'AA==' }],
    ['an unlock whose change is text', 'op', { type: 'unlock', term: 1, opId: 'o', room: ROOM, ops: 1, changed: 'yes', sv: 'AA==', edit: 'AA==', base: 'AA==', takeOut: 'AA==', prior: 'AA==' }],
    ['a lock answered with no state vector', 'fromWindow', { type: 'locked', opId: 'o' }],
    ['a lock answered with no snapshot', 'fromWindow', { type: 'locked', opId: 'o', sv: 'AA==' }],
    ['an ack with no snapshot', 'op', { type: 'ack', term: 1, opId: 'o', server: 's', conns: [], sv: 'AA==' }],
    ['an owner\'s hello with no snapshot of its room', 'op', { type: 'hello', term: 1, id: 'a-1', gen: 0, ops: 0, base: 'AA==' }],
    ['an ack with no state vector', 'op', { type: 'ack', term: 1, opId: 'o', server: 's', conns: [] }],
    ['a hello with no base', 'toWindow', { type: 'hello', gen: 0, ops: 0 }],
    ['a hello whose Deletes are not a list', 'toWindow', { type: 'hello', gen: 0, ops: 0, base: 'AA==', deletes: 2 }],
    ['a hello naming a Delete with no op', 'toWindow', { type: 'hello', gen: 0, ops: 0, base: 'AA==', deletes: [{ ops: 1 }] }],
    ['a hello naming an op with nothing it removed', 'toWindow', { type: 'hello', gen: 0, ops: 0, base: 'AA==', ran: [{ ops: 1, saved: 'AA==' }] }],
    ['an owner\'s hello whose ops are not a list', 'op', { type: 'hello', term: 1, id: 'a-1', gen: 0, ops: 0, base: 'AA==', holds: 'AA==', ran: 2 }],
    ['an owner\'s hello naming a Delete at no count', 'op', { type: 'hello', term: 1, id: 'a-1', gen: 0, ops: 0, base: 'AA==', holds: 'AA==', deletes: [{ ops: -1, opId: 'o' }] }],
    ['an unlock whose Delete is not a flag', 'toWindow', { type: 'unlock', opId: 'o', ops: 1, changed: true, sv: 'AA==', edit: 'AA==', base: 'AA==', takeOut: 'AA==', prior: 'AA==', deleted: 'yes' }],
    ['a lineage that is negative', 'toWindow', { type: 'lineage', gen: -1 }],
    ['the move of a room per version', 'toWindow', { type: 'moved', epoch: 1 }],
    ['an operation with no kind', 'fromWindow', { type: 'start', opId: 'o', op: { room: ROOM } }],
    ['an operation whose kind is not text', 'fromWindow', { type: 'start', opId: 'o', op: { kind: 3 } }],
    ['a done whose outcome is text', 'fromWindow', { type: 'done', opId: 'o', ok: 'yes' }],
    ['a write of a kind the relay never runs', 'relay', { type: 'write', term: 1, id: 'w', server: 's', conn: 'c', iri: '/a', kind: 'delete', background: false }],
    ['a write with no server to answer', 'relay', { type: 'write', term: 1, id: 'w', conn: 'c', iri: '/a', kind: 'write', background: false }],
    ['a write whose body is not an object', 'relay', { type: 'write', term: 1, id: 'w', server: 's', conn: 'c', iri: '/a', kind: 'write', background: false, body: 'html' }],
    ['presence naming a connection\'s room by a number', 'op', { type: 'here', term: 1, server: 's', conns: { c: 2 } }],
    ['an optional notice that is not text', 'toWindow', { type: 'hello', gen: 0, ops: 0, base: 'AA==', notice: 5 }],
  ] as const)('%s is refused', (_reason, hop, input) => {
    expect(decodeMessage(hop as Hop, typeof input === 'string' ? input : JSON.stringify(input))).toBeUndefined()
  })

  test.each([
    ['fromWindow', { type: 'start', opId: 'o', op: { kind: 'keep', room: ROOM, update: 'AA==', seen: 'AA==' } }],
    ['fromWindow', { type: 'start', opId: 'o', op: { kind: 'merge' } }],
    ['op', { type: 'start', term: 1, server: 's', conn: 'c', person: 'p', user: '/u', opId: 'o', op: { kind: 'keep', room: ROOM } }],
  ] as const)('a start of a kind this version no longer runs is read as retired, whatever it carries (%s)', (hop, input) => {
    expect((decodeMessage(hop, JSON.stringify(input)) as { op?: unknown } | undefined)?.op).toEqual({ kind: 'retired' })
  })

  test('a retired op is never sent', () => {
    expect(() => encodeMessage('fromWindow', { type: 'start', opId: 'o', op: { kind: 'retired' } })).toThrow()
  })

  test('a malformed message is never sent', () => {
    expect(() => encodeMessage('op', { type: 'go', term: -1, opId: 'o' })).toThrow()
  })
})

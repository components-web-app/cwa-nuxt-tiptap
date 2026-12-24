import { describe, expect, test } from 'vitest'
import { decodeMessage, encodeMessage } from './protocol'
import type { Hop, Messages } from './protocol'

const bytes = (...values: number[]) => new Uint8Array(values)
const ROOM = 'example.com/_api/component/html_contents/1#html@2'
const OLD_ROOM = 'example.com/_api/component/html_contents/1#html@1'

const samples: { [H in Hop]: Messages[H][] } = {
  fromWindow: [
    { type: 'locked', opId: 'op-1' },
    { type: 'start', opId: 'op-1', op: { kind: 'publish', iri: '/_api/component/html_contents/1', targetIri: '/_api/component/html_contents/1-draft', at: '2026-12-25T00:00:00Z' } },
    { type: 'start', opId: 'op-2', op: { kind: 'delete', iri: '/_api/component/html_contents/1-draft', targetIri: '/_api/component/html_contents/1-draft' } },
    { type: 'start', opId: 'op-3', op: { kind: 'restore', iri: '/_api/component/html_contents/1', targetIri: '/_api/component/html_contents/1' } },
    { type: 'start', opId: 'op-4', op: { kind: 'keep', room: ROOM, update: bytes(1, 2, 3) } },
    { type: 'start', opId: 'op-5', op: { kind: 'handoff', room: ROOM } },
    { type: 'start', opId: 'op-6', op: { kind: 'moved', room: ROOM } },
    { type: 'done', opId: 'op-1', ok: false },
    { type: 'resync', room: ROOM },
  ],
  toWindow: [
    { type: 'lock', opId: 'op-1', until: 1_800_000_000_000 },
    { type: 'unlock', opId: 'op-1', epoch: 3, base: bytes(0, 255) },
    { type: 'unlock', opId: 'op-1', epoch: 0, base: bytes(), name: '/_api/component/html_contents/1-draft' },
    { type: 'unlock', opId: 'op-1', epoch: 4, base: bytes(1), notice: 'Restored by Ann' },
    { type: 'unlock', opId: 'op-1', epoch: 4, base: bytes(1), prior: bytes(2) },
    { type: 'moved', epoch: 4 },
    { type: 'moved', epoch: 0, name: '/_api/component/html_contents/1' },
    { type: 'ended', name: '/_api/component/html_contents/1' },
    { type: 'go', opId: 'op-1' },
    { type: 'fail', opId: 'op-1', reason: 'timeout' },
  ],
  op: [
    { type: 'owner', term: 7, server: 'server-a' },
    { type: 'typed', term: 7, server: 'server-b', conn: 'conn-1', room: ROOM },
    { type: 'saved', term: 7, room: ROOM, version: 12, snapshot: bytes(9, 8, 7) },
    { type: 'moved', term: 7, server: 'server-b', room: OLD_ROOM, epoch: 2 },
    { type: 'moved', term: 7, server: 'server-b', room: OLD_ROOM, epoch: 0, name: '/_api/component/html_contents/1' },
    { type: 'lock', term: 7, opId: 'op-1', rooms: { [ROOM]: bytes(1), [OLD_ROOM]: bytes(2) }, until: 1_800_000_000_000 },
    { type: 'ack', term: 7, opId: 'op-1', server: 'server-b', conns: ['conn-1', 'conn-2'] },
    { type: 'ack', term: 7, opId: 'op-1', server: 'server-c', conns: [] },
    { type: 'reply', term: 7, opId: 'op-1', conn: 'conn-1', room: ROOM, update: bytes(4, 5) },
    { type: 'cut', term: 7, opId: 'op-1', conns: ['conn-2'] },
    { type: 'unlock', term: 7, opId: 'op-1', epochs: { [OLD_ROOM]: 2 }, bases: { [OLD_ROOM]: bytes(6) }, name: '/_api/component/html_contents/1' },
    { type: 'unlock', term: 7, opId: 'op-1', epochs: { [ROOM]: 3 }, bases: { [ROOM]: bytes(6) } },
    { type: 'unlock', term: 7, opId: 'op-1', epochs: { [ROOM]: 3 }, bases: { [ROOM]: bytes(6) }, notice: 'Restored by Ann', actor: 'p-1' },
    { type: 'unlock', term: 7, opId: 'op-1', epochs: { [ROOM]: 3 }, bases: { [ROOM]: bytes(6) }, priors: { [ROOM]: bytes(5) } },
    { type: 'ended', term: 7, room: ROOM, name: '/_api/component/html_contents/1' },
    { type: 'start', term: 7, server: 'server-b', conn: 'conn-1', person: 'p-1', opId: 'op-1', op: { kind: 'handoff', room: ROOM } },
    { type: 'go', term: 7, opId: 'op-1' },
    { type: 'fail', term: 7, opId: 'op-1', reason: 'busy' },
    { type: 'done', term: 7, opId: 'op-1', ok: true, person: 'p-1' },
    { type: 'refused', term: 7, conn: 'conn-1', room: ROOM, clientIds: [12, 3_000_000_000], undo: new Uint8Array([0, 0]) },
    { type: 'here', term: 7, server: 'server-b', conns: { 'conn-1': ROOM, 'conn-2': OLD_ROOM } },
    { type: 'left', term: 7, server: 'server-b', conn: 'conn-1', room: ROOM, update: bytes(3, 1) },
  ],
  relay: [
    { type: 'write', term: 7, id: 'w-1', server: 'server-a', conn: 'conn-1', kind: 'write', iri: '/_api/component/html_contents/1', published: true, ifMatch: '"3"', background: false, body: { html: '<p>A</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'h', version: 2 } } } },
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
    const text = encodeMessage('op', { type: 'reply', term: 1, opId: 'o', conn: 'c', room: ROOM, update: bytes(251, 255, 0) })

    expect(JSON.parse(text).update).toBe('+/8A')
  })

  test('every byte value, and an update too long to pass as one argument list, come back whole', () => {
    const every = Uint8Array.from({ length: 256 }, (_, index) => index)
    const long = Uint8Array.from({ length: 300_000 }, (_, index) => (index * 7) % 256)

    const back = (update: Uint8Array) => (decodeMessage('op', encodeMessage('op', { type: 'reply', term: 1, opId: 'o', conn: 'c', room: ROOM, update })) as { update: Uint8Array }).update

    expect([back(every), back(long)]).toEqual([every, long])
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
    ['bytes that are not base64', 'op', { type: 'reply', term: 1, opId: 'o', conn: 'c', room: ROOM, update: 'AQ*D' }],
    ['base64 of a wrong length', 'op', { type: 'reply', term: 1, opId: 'o', conn: 'c', room: ROOM, update: 'AQI' }],
    ['a list of connections holding a number', 'op', { type: 'cut', term: 1, opId: 'o', conns: ['c', 2] }],
    ['bases holding a number', 'op', { type: 'unlock', term: 1, opId: 'o', epochs: { [ROOM]: 1 }, bases: { [ROOM]: 1 } }],
    ['epochs holding text', 'op', { type: 'unlock', term: 1, opId: 'o', epochs: { [ROOM]: 'one' }, bases: {} }],
    ['epochs that are a list', 'op', { type: 'unlock', term: 1, opId: 'o', epochs: [1], bases: {} }],
    ['an unknown operation', 'fromWindow', { type: 'start', opId: 'o', op: { kind: 'merge', room: ROOM } }],
    ['a Keep mine with no text', 'fromWindow', { type: 'start', opId: 'o', op: { kind: 'keep', room: ROOM } }],
    ['a done whose outcome is text', 'fromWindow', { type: 'done', opId: 'o', ok: 'yes' }],
    ['a write of a kind the relay never runs', 'relay', { type: 'write', term: 1, id: 'w', server: 's', conn: 'c', iri: '/a', kind: 'delete', background: false }],
    ['a write with no server to answer', 'relay', { type: 'write', term: 1, id: 'w', conn: 'c', iri: '/a', kind: 'write', background: false }],
    ['a write whose body is not an object', 'relay', { type: 'write', term: 1, id: 'w', server: 's', conn: 'c', iri: '/a', kind: 'write', background: false, body: 'html' }],
    ['presence naming a connection\'s room by a number', 'op', { type: 'here', term: 1, server: 's', conns: { c: 2 } }],
    ['an optional name that is not text', 'toWindow', { type: 'moved', epoch: 1, name: 5 }],
  ] as const)('%s is refused', (_reason, hop, input) => {
    expect(decodeMessage(hop as Hop, typeof input === 'string' ? input : JSON.stringify(input))).toBeUndefined()
  })

  test('a malformed message is never sent', () => {
    expect(() => encodeMessage('op', { type: 'go', term: -1, opId: 'o' })).toThrow()
  })
})

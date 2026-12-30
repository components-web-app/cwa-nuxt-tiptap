import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeBlob } from '../../../../test/utils/signed-blobs'
import { staleRow } from '../owner/stale-row'
import { blobOf, createSavingWorld, D, htmlOf, isRowWrite, isWrite, LINEAGE, P, texts } from '../../../../test/utils/saving-world'
import type { SavingWorld } from '../../../../test/utils/saving-world'

const D2 = `${P}-draft-2`
const stateOf = (call: { body?: Record<string, any> }) => call.body?.collaborationStates?.html
const docOfY = (y: Uint8Array) => {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, y)
  return doc
}

async function drafted(options: Parameters<typeof createSavingWorld>[0] = {}) {
  const world = await createSavingWorld(options)
  world.write('<p>Start more</p>')
  await world.save()
  world.calls.length = 0
  world.heard.named.length = 0
  return world
}

function moduleSavesAnotherField(world: SavingWorld) {
  world.fake.handle('module', P, { method: 'PATCH', headers: { 'if-match': `"${world.api.live.version}"` }, body: { title: 'Another field' } })
}

describe('where a save goes (test 51)', () => {
  test('with no draft known, a save goes to the published IRI with its version and no state version, and the draft it makes becomes the target', async () => {
    const world = await createSavingWorld()
    world.write('<p>Start more</p>')

    const outcome = await world.save()
    const [write] = world.writes()

    expect([outcome, write!.path, write!.ifMatch, 'version' in stateOf(write!), world.room.target.iri, world.room.target.draft, world.room.target.version, world.api.draft?.html]).toEqual(['saved', P, '"1"', false, D, true, 1, '<p>Start more</p>'])
  })

  test('once a draft is known, a save goes to its IRI with its version and its state version', async () => {
    const world = await drafted()
    world.write('<p>Start more again</p>')

    const outcome = await world.save()
    const [write] = world.writes()

    expect([outcome, write!.path, write!.ifMatch, stateOf(write!).version, world.api.draft?.html]).toEqual(['saved', D, '"1"', 1, '<p>Start more again</p>'])
  })

  test('each save to the draft lands with one write', async () => {
    const world = await drafted()
    for (const word of ['one', 'two', 'three']) {
      world.write(`<p>Start more ${word}</p>`)
      await world.save()
    }

    expect(world.writes().map(({ path, status }) => [path, status])).toEqual([[D, 200], [D, 200], [D, 200]])
  })

  test('a save to a version that can\'t be published is written to it, with its state version', async () => {
    const world = await createSavingWorld({ publishable: false })
    world.write('<p>Start more</p>')

    const outcome = await world.save()
    const [write] = world.writes()

    expect([outcome, write!.path, stateOf(write!).version, world.room.target.iri, world.room.target.version, world.api.draft, world.api.live.html]).toEqual(['saved', P, 1, P, 2, undefined, '<p>Start more</p>'])
  })

  test('a save whose HTML is unchanged writes the state alone, with If-Match on the row', async () => {
    const world = await drafted()
    const row = world.room.target.row!
    world.doc.transact(() => world.doc.getMap('other').set('mark', 1), { source: 'window' })

    const outcome = await world.save()
    const sent = world.calls.filter(isRowWrite)

    expect([outcome, world.writes().length, sent.map(({ method, path, ifMatch }) => [method, path, ifMatch]), world.room.target.row?.version]).toEqual(['saved', 0, [['PATCH', row.iri, `"${row.version}"`]], row.version + 1])
  })

  test('a state written alone with no answer, read back as landed after a change from outside, keeps the target it was written for', async () => {
    const world = await drafted()
    const { version, html, row } = world.room.target
    world.fault((call) => {
      const outside = isRowWrite(call)
      outside && (world.api.draft = { iri: D, html: '<p>Someone else</p>', version: version + 1 })
      return outside
    }, 'lands-lost')
    world.doc.transact(() => world.doc.getMap('other').set('mark', 1), { source: 'window' })

    const outcome = await world.save()

    expect([outcome, world.room.target.version, world.room.target.html, world.room.saved.html, world.room.target.row?.version]).toEqual(['saved', version, html, html, row!.version + 1])
  })

  test('a save with nothing new since the last writes nothing', async () => {
    const world = await drafted()

    expect([await world.save(), world.calls.length]).toEqual(['nothing', 0])
  })

  test('the state written carries the room\'s generation and lineage, and the owner\'s term, server and op count', async () => {
    const world = await createSavingWorld()
    world.world.term = 3
    world.write('<p>Start more</p>')
    await world.save()

    const { gen, lineage, term, server, ops } = decodeBlob(stateOf(world.writes()[0]!).state, stateOf(world.writes()[0]!).htmlHash)!
    expect({ gen, lineage, term, server, ops }).toEqual({ gen: 0, lineage: LINEAGE, term: 3, server: 'a', ops: 0 })
  })

  test('saves run one at a time: the next is sent only once the last is answered', async () => {
    const world = await createSavingWorld()
    const release = world.hold(isWrite)
    world.write('<p>Start more</p>')
    const first = world.save()
    world.write('<p>Start more again</p>')
    const second = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    const whileOut = world.writes().length
    release()

    expect([whileOut, await first, await second, world.writes().map(({ path }) => path)]).toEqual([1, 'saved', 'saved', [P, D]])
  })

  test('a save holds as saved exactly the state it sent, never the room as it is when the answer comes', async () => {
    const world = await createSavingWorld()
    const release = world.hold(isWrite)
    world.write('<p>Start more</p>')
    const given = world.input()
    const saving = world.saveInput(given)
    await new Promise(resolve => setTimeout(resolve, 20))
    world.write('<p>Start more typed later</p>')
    release()
    await saving

    expect([world.room.saved.y, world.room.saved.html, Y.equalSnapshots(world.room.saved.snapshot, Y.decodeSnapshot(given.snapshot))]).toEqual([given.y, '<p>Start more</p>', true])
  })

  test('a save is sent in the background only when the owner says so', async () => {
    const world = await createSavingWorld()
    world.write('<p>Start more</p>')
    await world.save()
    world.write('<p>Start more again</p>')
    await world.save(world.alice, { background: true })

    expect(world.writes().map(({ background }) => background)).toEqual([false, true])
  })
})

describe('each answer of the API leads to its one next step (final.md §4)', () => {
  test('200: the windows hear saving, then saved with the stored item, and the owner holds the version it names', async () => {
    const world = await createSavingWorld()
    world.write('<p>Start more</p>')
    await world.save()

    const [last] = world.heard.retargets.slice(-1)
    expect([world.heard.reports.map(([kind]) => kind), (world.heard.reports[1]![1] as Record<string, any>)['@id'], last!.target.iri, last!.target.version, last!.target.html, last!.saved?.html]).toEqual([['saving', 'saved'], D, D, 1, '<p>Start more</p>', '<p>Start more</p>'])
  })

  test('412 from the published IRI with a draft holding our last saved HTML and our row: the draft becomes the target, and the save is sent to it', async () => {
    const world = await createSavingWorld()
    world.api.draft = { iri: D, html: '<p>Start</p>', version: 4 }
    world.api.draftState = { state: blobOf(world.room.saved.y, texts.hash('<p>Start</p>')), htmlHash: texts.hash('<p>Start</p>'), version: 2, forVersion: 4 }
    world.write('<p>Start more</p>')

    const outcome = await world.save()
    const writes = world.writes()

    expect([outcome, writes.map(({ path, ifMatch, status }) => [path, ifMatch, status]), stateOf(writes[1]!).version, world.heard.outside.length, world.api.draft?.html]).toEqual(['saved', [[P, '"1"', 412], [D, '"4"', 200]], 2, 0, '<p>Start more</p>'])
  })

  test('412 from the published IRI with a draft of other HTML: an outside op, and nothing written over it', async () => {
    const world = await createSavingWorld()
    world.api.draft = { iri: D, html: '<p>Someone else</p>', version: 1 }
    world.write('<p>Start more</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().length, world.heard.outside.map(({ iri, html }) => [iri, html]), world.api.draft?.html]).toEqual(['outside', 1, [[D, '<p>Someone else</p>']], '<p>Someone else</p>'])
  })

  test('inside an operation, a write from outside is returned and no operation is started', async () => {
    const world = await createSavingWorld()
    world.api.draft = { iri: D, html: '<p>Someone else</p>', version: 1 }
    world.write('<p>Start more</p>')

    expect([await world.save(world.alice, { alone: true }), world.heard.outside.length, world.heard.later.length]).toEqual(['outside', 0, 0])
  })

  test('412 from the draft whose HTML and row are still ours: its row is taken up, and the save is sent again', async () => {
    const world = await drafted()
    const row = world.room.target.row!
    world.fake.handle('fence', row.iri, { method: 'PATCH', headers: { 'if-match': `"${row.version}"` }, body: { state: row.state } })
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().map(({ path, status }) => [path, status]), world.heard.outside.length, world.api.draft?.html]).toEqual(['saved', [[D, 412], [D, 200]], 0, '<p>Start more again</p>'])
  })

  test('412 from the draft after another writer changed its HTML: an outside op, and their HTML is never written over (test 59)', async () => {
    const world = await drafted()
    world.fake.handle('connector', D, { method: 'PATCH', body: { html: '<p>From the connector</p>' } })
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().length, world.heard.outside.map(({ html }) => html), world.api.draft?.html]).toEqual(['outside', 1, ['<p>From the connector</p>'], '<p>From the connector</p>'])
  })

  test('412 from the draft, then the draft published before the re-read: the live version decides, and the text is not gone', async () => {
    const world = await drafted()
    world.fake.handle('connector', D, { method: 'PATCH', body: { html: '<p>From the connector</p>' } })
    const release = world.hold(call => call.method === 'GET' && call.path === D)
    world.write('<p>Start more again</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.api.publish()
    release()

    expect([await saving, world.heard.gone, world.heard.outside.map(({ iri, html }) => [iri, html])]).toEqual(['outside', 0, [[P, '<p>From the connector</p>']]])
  })

  test('404 from the draft, then a newer draft: an outside op', async () => {
    const world = await drafted()
    world.api.publish()
    world.api.draft = { iri: D2, html: '<p>A newer draft</p>', version: 1 }
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().map(({ path, status }) => [path, status]), world.heard.outside.map(({ iri }) => iri)]).toEqual(['outside', [[D, 404]], [D2]])
  })

  test('404 from the draft, then a live version with other HTML: an outside op', async () => {
    const world = await drafted()
    world.api.discard()
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.heard.outside.map(({ iri, html }) => [iri, html]), world.api.live.html]).toEqual(['outside', [[P, '<p>Start</p>']], '<p>Start</p>'])
  })

  test('404 from the draft, then a live version holding our last saved HTML: a publish took our words, and the save makes a new draft', async () => {
    const world = await drafted()
    world.api.publish()
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().map(({ path, ifMatch, status }) => [path, ifMatch, status]), world.heard.outside.length, world.room.target.iri, world.api.draft]).toEqual(['saved', [[D, '"1"', 404], [P, '"2"', 200]], 0, D2, { iri: D2, html: '<p>Start more again</p>', version: 1 }])
  })

  test('no answer from the draft, then a re-read finding it gone and a live version holding our last saved HTML: a publish took our words, and the save makes a new draft', async () => {
    const world = await drafted()
    world.api.publish()
    world.fault(isWrite, 'lost')
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().map(({ path, ifMatch, status }) => [path, ifMatch, status]), world.heard.outside.length, world.room.target.iri, world.api.draft]).toEqual(['saved', [[D, '"1"', 0], [P, '"2"', 200]], 0, D2, { iri: D2, html: '<p>Start more again</p>', version: 1 }])
  })

  test('a save whose target an op moves while its write is out is never sent to where the op moved it, and is tried again later from the room', async () => {
    const world = await drafted()
    const release = world.hold(isWrite)
    world.write('<p>Start more again</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.api.discard()
    const live = world.rowOf(P)!
    world.moveTarget(world.targetOf(P), { y: live.y, snapshot: Y.snapshot(docOfY(live.y)), html: '<p>Start</p>' })
    release()

    expect([await saving, world.writes().map(({ path, status }) => [path, status]), world.heard.later, world.heard.outside.length, world.heard.reports.filter(([kind]) => kind === 'failed'), world.api.draft, world.api.live.html]).toEqual(['failed', [[D, 404]], [world.alice], 0, [], undefined, '<p>Start</p>'])
  })

  test('a save whose target moves outside any op while its write is out is never sent to where it moved, and is tried again later from the room', async () => {
    const world = await drafted()
    const release = world.hold(isWrite)
    world.write('<p>Start more again</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.api.discard()
    const live = world.rowOf(P)!
    world.deps.retarget(world.targetOf(P), { y: live.y, snapshot: Y.snapshot(docOfY(live.y)), html: '<p>Start</p>' })
    release()

    expect([await saving, world.writes().map(({ path, status }) => [path, status]), world.heard.later, world.api.draft, world.api.live.html]).toEqual(['failed', [[D, 404]], [world.alice], undefined, '<p>Start</p>'])
  })

  test('a save whose write is out when a later op locks is never sent again as it was, and is tried again later from the room', async () => {
    const world = await drafted()
    const release = world.hold(isWrite)
    world.write('<p>Start more again</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.api.discard()
    world.lockOp()
    release()

    expect([await saving, world.writes().map(({ path, status }) => [path, status]), world.heard.later, world.api.draft, world.api.live.html]).toEqual(['failed', [[D, 404]], [world.alice], undefined, '<p>Start</p>'])
  })

  test('404 from the published IRI: the component is gone', async () => {
    const world = await createSavingWorld()
    world.api.remove(P)
    world.write('<p>Start more</p>')

    expect([await world.save(), world.heard.gone, world.heard.later.length]).toEqual(['gone', 1, 0])
  })

  test('inside an operation, a gone component is returned and no operation is started', async () => {
    const world = await createSavingWorld()
    world.api.remove(P)
    world.write('<p>Start more</p>')

    expect([await world.save(world.alice, { alone: true }), world.heard.gone]).toEqual(['gone', 0])
  })

  test.each([401, 403])('%i: refused for that typist, told only to them, and never sent again as anyone (test 45)', async (status) => {
    const world = await createSavingWorld()
    world.api.refuse.alice = { writes: status }
    world.write('<p>Start more</p>')

    const outcome = await world.save()

    expect([outcome, world.heard.refused, world.heard.reports.slice(-1)[0], world.writes().length, world.heard.later.length, new Set(world.calls.map(({ cookie }) => cookie))]).toEqual(['refused', [world.alice], ['failed', status, 'alice'], 1, 0, new Set(['alice'])])
  })

  test.each([409, 422])('%i: failed in the bar, and never sent again', async (status) => {
    const world = await createSavingWorld()
    world.fault(isWrite, status)
    world.write('<p>Start more</p>')

    const outcome = await world.save()

    expect([outcome, world.heard.reports.slice(-1)[0], world.writes().length, world.heard.later.length, world.heard.outside.length, world.heard.logs.filter(({ event }) => event === 'invalid').map(({ fields }) => fields.status)]).toEqual(['failed', ['failed', status, 'alice'], 1, 0, 0, [status]])
  })

  test('content refused twice in a row is reported and logged once', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 422, 2)
    world.write('<p>Start more</p>')
    await world.save()
    world.write('<p>Start more again</p>')
    await world.save()

    expect([world.heard.reports.filter(([kind]) => kind === 'failed'), world.heard.logs.filter(({ event }) => event === 'invalid').length]).toEqual([[['failed', 422, 'alice']], 1])
  })

  test('5xx: failed in the bar, and tried again later with the same cookie', async () => {
    const world = await createSavingWorld()
    const bob = world.connect('bob')
    world.fault(isWrite, 503)
    world.write('<p>Start more</p>')

    const outcome = await world.save(bob)

    expect([outcome, world.heard.reports.slice(-1)[0], world.heard.later, world.writes().length]).toEqual(['failed', ['failed', 503, 'bob'], [bob], 1])
  })

  test('no answer, and a re-read shows the write never landed: tried again later with the same cookie', async () => {
    const world = await createSavingWorld()
    const bob = world.connect('bob')
    world.fault(isWrite, 'lost')
    world.write('<p>Start more</p>')

    const outcome = await world.save(bob)

    expect([outcome, world.heard.later, world.writes().length, new Set(world.calls.map(({ cookie }) => cookie)), world.api.draft]).toEqual(['failed', [bob], 1, new Set(['bob']), undefined])
  })

  test('no answer, but a re-read shows the write landed: it counts as saved', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lands-lost')
    world.write('<p>Start more</p>')

    const outcome = await world.save()

    expect([outcome, world.heard.later.length, world.heard.outside.length, world.writes().length, world.room.target.iri, world.room.saved.html]).toEqual(['saved', 0, 0, 1, D, '<p>Start more</p>'])
  })

  test('no answer, and a re-read shows the write never landed, then it lands after all: the next save adopts it as the room\'s past and writes its own words over it', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lost')
    world.write('<p>Start more</p>')
    const given = await world.save()
    const late = world.writes()[0]!
    world.fake.handle(late.cookie, late.path, { method: 'PATCH', headers: { 'if-match': late.ifMatch! }, body: late.body })
    world.write('<p>Start more typed</p>')

    expect([given, await world.save(), world.heard.outside.length, world.writes().length, world.room.target.iri, world.room.saved.html, world.api.draft?.html]).toEqual(['failed', 'saved', 0, 3, D, '<p>Start more typed</p>', '<p>Start more typed</p>'])
  })

  test('the room\'s own write that lands after its answer was lost is still its saved past', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lands-lost')
    world.fault(call => call.method === 'GET', 503)
    world.write('<p>Start more</p>')
    const given = await world.save()
    world.write('<p>Start more typed</p>')

    expect([given, await world.save(), world.heard.outside.length, world.room.target.iri, world.room.saved.html, world.api.draft?.html]).toEqual(['failed', 'saved', 0, D, '<p>Start more typed</p>', '<p>Start more typed</p>'])
  })

  test('an older owner\'s write landing after a handoff is the new owner\'s saved past', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lost')
    world.write('<p>Start more</p>')
    const given = await world.save()
    const late = world.writes()[0]!
    world.world.term += 1
    world.fake.handle(late.cookie, late.path, { method: 'PATCH', headers: { 'if-match': late.ifMatch! }, body: late.body })
    world.write('<p>Start more typed</p>')

    expect([given, await world.save(), world.heard.outside.length, world.room.saved.html, decodeBlob(world.rowOf(D)!.state, world.rowOf(D)!.htmlHash)!.term]).toEqual(['failed', 'saved', 0, '<p>Start more typed</p>', world.world.term])
  })

  test('a 412 whose re-read shows the live row from before a discarded draft is an outside op, and the draft\'s words are never written back', async () => {
    const world = await drafted()
    world.api.discard()
    world.fault(isWrite, 412)
    world.write('<p>Start more again</p>')

    expect([await world.save(), world.heard.outside.map(({ iri, html }) => [iri, html]), world.api.draft, world.writes().length]).toEqual(['outside', [[P, '<p>Start</p>']], undefined, 1])
  })

  test('a row that holds a write given up on but not all of which the room holds is a change from outside', async () => {
    const world = await createSavingWorld()
    const elsewhere = docOfY(Y.encodeStateAsUpdate(world.doc))
    elsewhere.transact(() => texts.replace(elsewhere, '<p>Start elsewhere</p>'))
    world.fault(isWrite, 'lost')
    const given = await world.saveInput(world.input(elsewhere))
    const late = world.writes()[0]!
    world.fake.handle(late.cookie, late.path, { method: 'PATCH', headers: { 'if-match': late.ifMatch! }, body: late.body })
    world.write('<p>Start typed</p>')

    expect([given, await world.save(), world.heard.outside.length, world.room.saved.html]).toEqual(['failed', 'outside', 1, '<p>Start</p>'])
  })

  test('a re-read that fails is tried again later with the same cookie', async () => {
    const world = await createSavingWorld()
    const bob = world.connect('bob')
    world.api.conflicts = 1
    world.fault(call => call.method === 'GET', 503)
    world.write('<p>Start more</p>')

    expect([await world.save(bob), world.heard.later, world.writes().length, world.heard.reports.slice(-1)[0]]).toEqual(['failed', [bob], 1, ['failed', 503, 'bob']])
  })

  test('a 412 that keeps coming is sent at most three times, then tried again later', async () => {
    const world = await createSavingWorld()
    world.api.conflicts = 5
    world.write('<p>Start more</p>')

    expect([await world.save(), world.writes().length, world.heard.later, world.heard.outside.length]).toEqual(['failed', 3, [world.alice], 0])
  })

  test('a state too large for the API fails without being sent, and is not tried again', async () => {
    const world = await createSavingWorld()
    const big = new Y.Doc({ gc: false })
    big.getText('t').insert(0, 'x'.repeat(6_500_000))
    const outcome = await world.saveInput({ y: Y.encodeStateAsUpdate(big), snapshot: Y.encodeSnapshot(Y.snapshot(big)), html: '<p>Big</p>' })

    expect([outcome, world.calls.length, world.heard.later.length, world.heard.reports.slice(-1)[0]]).toEqual(['failed', 0, 0, ['failed', 413, 'alice']])
  })

  test('inside an operation, an answer to try again later is returned and nothing is scheduled', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 503)
    world.write('<p>Start more</p>')

    expect([await world.save(world.alice, { alone: true }), world.heard.later.length]).toEqual(['failed', 0])
  })

  test('a connection its server no longer holds leaves the save unsaved, for the owner to save with another typist', async () => {
    const world = await createSavingWorld()
    const bob = world.connect('bob')
    world.fault(isWrite, 421)
    world.write('<p>Start more</p>')

    expect([await world.save(bob), world.heard.later.length, world.heard.refused.length, world.writes().length]).toEqual(['unsaved', 0, 0, 1])
  })
})

describe('a stale owner (test 44)', () => {
  test('a save while the owner no longer holds the lease sends nothing', async () => {
    const world = await createSavingWorld()
    world.world.acting = false
    world.write('<p>Start more</p>')

    expect([await world.save(), world.calls.length, world.heard.reports.length]).toEqual(['stopped', 0, 0])
  })

  test('a lease lost while a re-read is out sends nothing more', async () => {
    const world = await createSavingWorld()
    world.api.conflicts = 1
    const release = world.hold(call => call.method === 'GET' && !call.path.includes('collaboration_states'))
    world.write('<p>Start more</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.world.acting = false
    release()

    expect([await saving, world.writes().length]).toEqual(['stopped', 1])
  })

  test('a lease lost while a write is out takes nothing from its answer', async () => {
    const world = await createSavingWorld()
    const release = world.hold(isWrite)
    world.write('<p>Start more</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.world.acting = false
    release()

    expect([await saving, world.heard.retargets.length, world.heard.reports.map(([kind]) => kind)]).toEqual(['stopped', 0, ['saving']])
  })

  test('a lease lost while a re-read is out starts no operation', async () => {
    const world = await createSavingWorld()
    world.api.draft = { iri: D, html: '<p>Someone else</p>', version: 1 }
    const release = world.hold(call => call.method === 'GET' && !call.path.includes('collaboration_states'))
    world.write('<p>Start more</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.world.acting = false
    release()

    expect([await saving, world.heard.outside.length]).toEqual(['stopped', 0])
  })

  test('a save that fails for any reason but the term ending fails with it', async () => {
    const world = await createSavingWorld()
    world.world.naming = Promise.reject(new Error('a bug'))
    world.write('<p>Start more</p>')

    await expect(world.save()).rejects.toThrow('a bug')
  })

  test('a lease lost while a cleaned save\'s row is read writes no row and throws nothing', async () => {
    const world = await createSavingWorld({ stores: html => html.replace(' evil', '') })
    const release = world.hold(call => call.method === 'GET' && call.path.includes('collaboration_states'))
    world.write('<p>Start evil words</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.world.acting = false
    release()
    const outcome = await saving.catch((error: unknown) => String(error))

    expect([outcome, world.calls.filter(isRowWrite).length, world.heard.reports.map(([kind]) => kind), texts.toHtml(world.doc)]).toEqual(['stopped', 0, ['saving'], '<p>Start evil words</p>'])
  })

  test('a row of a higher term stops the save and is named to the owner, with nothing written again', async () => {
    const world = await createSavingWorld()
    world.api.state = { state: blobOf(world.room.saved.y, texts.hash('<p>Start</p>'), 2), htmlHash: texts.hash('<p>Start</p>'), version: 2 }
    world.api.conflicts = 1
    world.write('<p>Start more</p>')

    const outcome = await world.save()

    expect([outcome, world.heard.higher.map(({ term }) => term), world.writes().length]).toEqual(['stopped', [2], 1])
  })
})

describe('the cookie a save goes with (test 45)', () => {
  test('every request of one save goes with the cookie it was given, re-reads and resends included', async () => {
    const world = await createSavingWorld()
    const bob = world.connect('bob')
    moduleSavesAnotherField(world)
    world.write('<p>Start more</p>')

    const outcome = await world.save(bob)

    expect([outcome, world.calls.length > 2, new Set(world.calls.map(({ cookie }) => cookie))]).toEqual(['saved', true, new Set(['bob'])])
  })
})

describe('the module saving another field (test 58)', () => {
  test('the draft it makes is taken up by our next save, with no operation and no conflict', async () => {
    const world = await createSavingWorld()
    moduleSavesAnotherField(world)
    world.write('<p>Start more</p>')

    const outcome = await world.save()
    const row = world.rowOf(D)

    expect([outcome, world.heard.outside.length, world.api.draft?.html, row?.lineage, world.room.target.iri, world.writes().map(({ path, status }) => [path, status])]).toEqual(['saved', 0, '<p>Start more</p>', LINEAGE, D, [[P, 412], [D, 200]]])
  })
})

describe('a version only goes to the IRI it came from (test 57)', () => {
  test('even after a publish where the draft and the live version share a number', async () => {
    const world = await createSavingWorld()
    world.write('<p>Start more</p>')
    await world.save()
    world.write('<p>Start more again</p>')
    await world.save()
    world.api.publish()
    world.write('<p>Start more and more</p>')
    await world.save()
    world.write('<p>Start more and more again</p>')
    await world.save()

    const writes = world.writes()
    expect([writes.map(({ path, ifMatch }) => [path, ifMatch]), writes.every(({ path, ifMatch }) => world.versionsSeen(path).has(ifMatch!))]).toEqual([[[P, '"1"'], [D, '"1"'], [D, '"2"'], [P, '"2"'], [D2, '"1"']], true])
  })
})

describe('the API cleaning what it stores (tests 56 and 60)', () => {
  const stores = (html: string) => html.replace(' evil', '')

  test('a save whose stored HTML differs from what was sent puts the stored HTML into the room, and the next load isn\'t taken for a change from outside (test 56)', async () => {
    const world = await createSavingWorld({ stores })
    world.write('<p>Start evil words</p>')

    const outcome = await world.save()
    const row = world.rowOf(D)!
    const draft = world.api.draft!

    expect([outcome, draft.html, texts.toHtml(world.doc), staleRow(row, draft, texts.hash), htmlOf(row.y), world.room.saved.html, world.room.target.row?.version]).toEqual(['saved', '<p>Start words</p>', '<p>Start words</p>', false, '<p>Start words</p>', '<p>Start words</p>', row.version])
  })

  test('the cleaning is the server\'s own change, credited to nobody, all of it', async () => {
    const world = await createSavingWorld({ stores })
    world.write('<p>Start evil words</p>')
    const before = Y.snapshot(world.doc)
    await world.save()
    const after = Y.snapshot(world.doc)
    const [credit] = world.heard.credits

    expect([world.heard.credits.length, credit!.clients.every(client => (after.sv.get(client) ?? 0) > (before.sv.get(client) ?? 0)), Y.equalDeleteSets(credit!.ds, Y.createDeleteSet()), [...credit!.ds.clients.keys()].every(client => before.sv.has(client))]).toEqual([1, true, false, true])
  })

  test('the cleaning changes only what the API changed, never typing that arrived after the send (test 60)', async () => {
    const world = await createSavingWorld({ stores })
    const release = world.hold(isWrite)
    world.write('<p>Start evil words</p>')
    const saving = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.write('<p>Start evil words typed later</p>')
    release()
    await saving

    expect([texts.toHtml(world.doc), htmlOf(world.rowOf(D)!.y), world.room.saved.html]).toEqual(['<p>Start words typed later</p>', '<p>Start words</p>', '<p>Start words</p>'])
  })

  test('a save whose input was taken before an earlier save\'s cleaning landed never puts the cleaning into the room twice', async () => {
    const world = await createSavingWorld({ stores: html => html.replace('evil', 'good') })
    world.write('<p>Start evil words</p>')
    const early = world.input()
    const release = world.hold(isWrite)
    const first = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.write('<p>Start evil words typed</p>')
    const second = world.saveInput({ ...world.input(), y: Y.mergeUpdates([early.y, world.input().y]) })
    release()
    await Promise.all([first, second])

    expect([texts.toHtml(world.doc), world.room.saved.html, htmlOf(world.rowOf(D)!.y)]).toEqual(['<p>Start good words typed</p>', '<p>Start good words typed</p>', '<p>Start good words typed</p>'])
  })

  test('a save taken before an earlier save\'s cleaning landed, whose row could not be read, never puts the cleaning into the room twice', async () => {
    const world = await createSavingWorld({ stores: html => html.replace('evil', 'good') })
    world.fault(call => call.method === 'GET' && call.path.includes('/_/collaboration_states'), 500)
    world.write('<p>Start evil words</p>')
    const release = world.hold(isWrite)
    const first = world.save()
    await new Promise(resolve => setTimeout(resolve, 20))
    world.write('<p>Start evil words typed</p>')
    const second = world.saveInput(world.input())
    release()
    await Promise.all([first, second])

    expect([texts.toHtml(world.doc), world.room.saved.html]).toEqual(['<p>Start good words typed</p>', '<p>Start good words typed</p>'])
  })

  test('a cleaned save whose row write gets no answer and never landed sends it again at once over the same version, so the row holds the cleaned state', async () => {
    const world = await createSavingWorld({ stores })
    const rowPatch = (call: { method: string, path: string }) => isRowWrite(call as never) && call.method === 'PATCH'
    world.fault(rowPatch, 'lost')
    world.write('<p>Start evil words</p>')

    const outcome = await world.save()
    const row = world.rowOf(D)!

    expect([outcome, world.calls.filter(rowPatch).map(({ ifMatch, status }) => [ifMatch, status]), htmlOf(row.y), staleRow(row, world.api.draft!, texts.hash), world.room.target.row?.version]).toEqual(['saved', [['"1"', 0], ['"1"', 200]], '<p>Start words</p>', false, row.version])
  })

  test('a draft made by a save whose stored HTML was cleaned, with the row read after it failing, is never taken for a change from outside on the next save', async () => {
    const world = await createSavingWorld({ stores })
    world.fault(call => call.method === 'GET' && call.path.includes('/_/collaboration_states'), 500)
    world.write('<p>Start evil words</p>')
    const first = await world.save()
    world.write('<p>Start words more</p>')
    const second = await world.save()

    expect([first, second, world.heard.outside.length, world.api.draft!.html, htmlOf(world.rowOf(D)!.y), staleRow(world.rowOf(D)!, world.api.draft!, texts.hash)]).toEqual(['saved', 'saved', 0, '<p>Start words more</p>', '<p>Start words more</p>', false])
  })

  test('a draft made by a cleaned save whose row read failed, then written from outside, is still taken for a change from outside', async () => {
    const world = await createSavingWorld({ stores })
    world.fault(call => call.method === 'GET' && call.path.includes('/_/collaboration_states'), 500)
    world.write('<p>Start evil words</p>')
    await world.save()
    await world.fake.handle('connector', D, { method: 'PATCH', body: { html: '<p>From the connector</p>' } })
    world.write('<p>Start words more</p>')

    expect([await world.save(), world.heard.outside.length]).toEqual(['outside', 1])
  })

  test('the cleaning goes into the room under the owner\'s origin', async () => {
    const world = await createSavingWorld({ stores })
    const origins: unknown[] = []
    world.write('<p>Start evil words</p>')
    world.doc.on('afterTransaction', transaction => origins.push(transaction.origin))
    await world.save()

    expect(origins).toEqual([world.origin])
  })

  test('the API and the site\'s schema disagreeing is logged once per text', async () => {
    const world = await createSavingWorld({ stores })
    world.write('<p>Start evil words</p>')
    await world.save()
    world.write('<p>Start evil words evil more</p>')
    await world.save()

    expect(world.heard.logs.filter(({ event }) => event === 'cleaned').length).toBe(1)
  })
})

describe('an API that stores HTML in its own form', () => {
  const own = (html: string) => html.replaceAll('<br>', '<br />')

  test.each([['a published text', false], ['a draft', true]])('typing on %s that ends as the API stored it writes its state alone, never its text, so no draft is made', async (_, draft) => {
    const world = await createSavingWorld({ html: '<p>Start<br />here</p>', draft, stores: own })
    world.write('<p>Start<br>here typed</p>')
    world.write('<p>Start<br>here</p>')

    const outcome = await world.save()
    const iri = draft ? D : P
    const row = world.rowOf(iri)!

    expect([outcome, world.writes().length, world.calls.filter(isRowWrite).length, world.api.draft?.iri, world.room.target.iri, world.room.target.html, world.room.saved.html, staleRow(row, draft ? world.api.draft! : world.api.live, texts.hash), Y.equalSnapshots(Y.snapshot(docOfY(row.y)), Y.snapshot(world.doc))]).toEqual(['saved', 0, 1, draft ? D : undefined, iri, '<p>Start<br />here</p>', '<p>Start<br />here</p>', false, true])
  })

  test('a save the API stored only in its own form puts nothing into the room, writes no row again, logs no cleaning, and holds what the API stored as saved', async () => {
    const world = await createSavingWorld({ stores: own })
    world.write('<p>Start<br>more</p>')
    const before = Y.snapshot(world.doc)

    const outcome = await world.save()

    expect([outcome, world.api.draft?.html, world.calls.filter(isRowWrite).length, world.heard.logs.filter(({ event }) => event === 'cleaned').length, world.heard.credits.length, Y.equalSnapshots(before, Y.snapshot(world.doc)), world.room.target.html, world.room.saved.html, staleRow(world.rowOf(D)!, world.api.draft!, texts.hash)]).toEqual(['saved', '<p>Start<br />more</p>', 0, 0, 0, true, '<p>Start<br />more</p>', '<p>Start<br />more</p>', false])
  })
})

describe('a save carrying an op\'s edit the room doesn\'t hold yet', () => {
  function edited(world: SavingWorld, html: string) {
    const fork = new Y.Doc({ gc: false })
    Y.applyUpdate(fork, Y.encodeStateAsUpdate(world.doc))
    const from = Y.encodeStateVector(fork)
    fork.transact(() => texts.replace(fork, html))
    return { ...world.input(fork), edit: Y.encodeStateAsUpdate(fork, from) }
  }

  test('puts it into the room once it lands, with the API\'s cleaning, in one change', async () => {
    const world = await createSavingWorld({ stores: html => html.replace(' evil', '') })
    const given = edited(world, '<p>Start evil edit</p>')
    const changes: string[] = []
    world.doc.on('afterTransaction', (transaction: Y.Transaction) => transaction.changed.size && changes.push(texts.toHtml(world.doc) ?? ''))

    const outcome = await world.saveInput(given)

    expect([outcome, changes, world.room.saved.html]).toEqual(['saved', ['<p>Start edit</p>'], '<p>Start edit</p>'])
  })

  test('stored by the API only in its own form, puts in only the edit, with no cleaning, and holds what the API stored as saved', async () => {
    const world = await drafted({ stores: html => html.replaceAll('<br>', '<br />') })
    const given = edited(world, '<p>Start<br>edit</p>')

    const outcome = await world.saveInput(given)

    expect([outcome, world.api.draft?.html, world.calls.filter(isRowWrite).length, world.heard.logs.filter(({ event }) => event === 'cleaned').length, world.heard.credits.length, Y.equalSnapshots(Y.snapshot(world.doc), Y.snapshot(docOfY(given.y))), world.room.saved.y === given.y, world.room.saved.html, staleRow(world.rowOf(D)!, world.api.draft!, texts.hash)]).toEqual(['saved', '<p>Start<br />edit</p>', 1, 0, 0, true, true, '<p>Start<br />edit</p>', false])
  })

  function watchedRow(world: SavingWorld) {
    const rows: { forVersion?: number, inRoom: boolean }[] = []
    world.fault((call) => {
      isRowWrite(call) && rows.push({ forVersion: call.body?.forVersion, inRoom: texts.toHtml(world.doc) !== '<p>Start more</p>' })
      return false
    }, 0)
    return rows
  }

  test('landing on the draft, writes the draft\'s row with the state it sent, for the version it made, before the edit goes into the room', async () => {
    const world = await drafted()
    const rows = watchedRow(world)
    const given = edited(world, '<p>Start more edit</p>')

    const outcome = await world.saveInput(given)
    const after = world.rowOf(D)!

    expect([outcome, rows, Y.equalSnapshots(Y.snapshot(docOfY(after.y)), Y.snapshot(docOfY(given.y))), staleRow(after, world.api.draft!, texts.hash), world.room.target.row?.version, world.room.saved.y === given.y, texts.toHtml(world.doc)]).toEqual(['saved', [{ forVersion: world.api.draft!.version, inRoom: false }], true, false, after.version, true, '<p>Start more edit</p>'])
  })

  test('making the draft, creates the draft\'s row with the state it sent, for the version it made, before the edit goes into the room', async () => {
    const world = await createSavingWorld()
    const rows: boolean[] = []
    world.fault((call) => {
      isRowWrite(call) && rows.push(texts.toHtml(world.doc) === '<p>Start edit</p>')
      return false
    }, 0)
    const given = edited(world, '<p>Start edit</p>')

    const outcome = await world.saveInput(given)
    const row = world.rowOf(D)

    expect([outcome, world.api.draft?.html, rows, row && Y.equalSnapshots(Y.snapshot(docOfY(row.y)), Y.snapshot(docOfY(given.y))), row?.forVersion, row?.htmlHash, world.room.target.iri, world.room.target.row?.version === row?.version, texts.toHtml(world.doc)]).toEqual(['saved', '<p>Start edit</p>', [false], true, world.api.draft!.version, texts.hash('<p>Start edit</p>'), D, true, '<p>Start edit</p>'])
  })

  test('cleaned by the API, writes the cleaned state as the row, and takes the cleaning from the state it sent', async () => {
    const world = await drafted({ stores: html => html.replace(' evil', '') })
    const given = edited(world, '<p>Start evil edit</p>')

    const outcome = await world.saveInput(given)
    const saved = docOfY(world.room.saved.y)
    const row = world.rowOf(D)!

    expect([outcome, world.calls.filter(isRowWrite).length, texts.toHtml(docOfY(row.y)), row.htmlHash, row.forVersion, Y.equalSnapshots(Y.snapshot(docOfY(row.y)), Y.snapshot(saved)), texts.toHtml(world.doc), texts.toHtml(saved), Y.snapshotContainsUpdate(Y.snapshot(saved), given.y), Y.snapshotContainsUpdate(Y.snapshot(world.doc), world.room.saved.y)]).toEqual(['saved', 1, '<p>Start edit</p>', texts.hash('<p>Start edit</p>'), world.api.draft!.version, true, '<p>Start edit</p>', '<p>Start edit</p>', true, true])
  })

  test('whose row write is refused, never puts the edit into the room, leaves its target and saved state as they were, and ends unsaved', async () => {
    const world = await drafted()
    const before = { target: world.room.target, saved: world.room.saved }
    world.fault(isRowWrite, 409)

    const outcome = await world.saveInput(edited(world, '<p>Start more edit</p>'))

    expect([outcome, texts.toHtml(world.doc), world.room.target === before.target, world.room.saved === before.saved, world.api.draft?.html]).toEqual(['unsaved', '<p>Start more</p>', true, true, '<p>Start more edit</p>'])
  })

  test('whose row write\'s outcome stays unknown, puts the edit into the room with the row behind, for the next save to catch up', async () => {
    const world = await drafted()
    const before = world.rowOf(D)!
    world.fault(isRowWrite, 'lost', 3)

    const outcome = await world.saveInput(edited(world, '<p>Start more edit</p>'))

    expect([outcome, texts.toHtml(world.doc), world.room.target.version, world.room.target.row?.version === before.version, world.rowOf(D)!.state === before.state]).toEqual(['saved', '<p>Start more edit</p>', world.api.draft!.version, true, true])
  })

  test('whose row write the API fails on every try, as unknown as one with no answer, puts the edit into the room with the row behind', async () => {
    const world = await drafted()
    const before = world.rowOf(D)!
    world.fault(isRowWrite, 503, 3)

    const outcome = await world.saveInput(edited(world, '<p>Start more edit</p>'))

    expect([outcome, texts.toHtml(world.doc), world.room.target.row?.version === before.version]).toEqual(['saved', '<p>Start more edit</p>', true])
  })

  test('leaves the room as it was when the owner stands down while its row is written', async () => {
    const world = await drafted()
    const release = world.hold(isRowWrite)
    const saving = world.saveInput(edited(world, '<p>Start more edit</p>'))
    await new Promise(resolve => setTimeout(resolve, 20))
    world.world.acting = false
    release()

    expect([await saving, texts.toHtml(world.doc)]).toEqual(['stopped', '<p>Start more</p>'])
  })

  test('leaves the room as it was when it fails', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 500)

    const outcome = await world.saveInput(edited(world, '<p>Start edit</p>'))

    expect([outcome, texts.toHtml(world.doc)]).toEqual(['failed', '<p>Start</p>'])
  })

  test('puts it into the room when a re-read shows it landed with no answer', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lands-lost')

    const outcome = await world.saveInput(edited(world, '<p>Start edit</p>'))

    expect([outcome, texts.toHtml(world.doc), world.room.saved.html]).toEqual(['saved', '<p>Start edit</p>', '<p>Start edit</p>'])
  })

  test('sent with no answer, and a re-read showing it never landed, is sent again at once over the same version, so it can never land after the op gave up', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lost')

    const outcome = await world.saveInput(edited(world, '<p>Start edit</p>'))

    expect([outcome, texts.toHtml(world.doc), world.writes().map(({ ifMatch }) => ifMatch), world.heard.later]).toEqual(['saved', '<p>Start edit</p>', ['"1"', '"1"'], []])
  })

  test('given up on, is never later taken as the room\'s own: landing after all, the next save finds it a change from outside', async () => {
    const world = await createSavingWorld()
    world.fault(isWrite, 'lost', 3)
    const given = await world.saveInput(edited(world, '<p>Start edit</p>'))
    const late = world.writes()[0]!
    world.fake.handle(late.cookie, late.path, { method: 'PATCH', headers: { 'if-match': late.ifMatch! }, body: late.body })
    world.write('<p>Start typed</p>')

    const next = await world.save()

    expect([given, next, world.heard.outside.length, texts.toHtml(world.doc)]).toEqual(['failed', 'outside', 1, '<p>Start typed</p>'])
  })

  test('given up on, an earlier save that never answered is adopted when it lands after all, and the next save\'s words are written over it', async () => {
    const world = await drafted()
    world.fault(isWrite, 'lost')
    world.write('<p>Start more typed</p>')
    await world.save()
    const late = world.writes()[0]!
    world.fault(isWrite, 'lost', 3)
    await world.saveInput(edited(world, '<p>Start edit</p>'))
    world.fake.handle(late.cookie, late.path, { method: 'PATCH', headers: { 'if-match': late.ifMatch! }, body: late.body })
    world.write('<p>Start more typed again</p>')

    expect([await world.save(), world.heard.outside.length, world.room.saved.html, world.api.draft?.html]).toEqual(['saved', 0, '<p>Start more typed again</p>', '<p>Start more typed again</p>'])
  })

  test('leaves the room as it was when the owner stands down before it lands there', async () => {
    const world = await createSavingWorld()
    const release = world.hold(call => call.method === 'GET' && call.path.includes('/_/collaboration_states'))
    const saving = world.saveInput(edited(world, '<p>Start edit</p>'))
    await new Promise(resolve => setTimeout(resolve, 20))
    world.world.acting = false
    release()
    await saving

    expect(texts.toHtml(world.doc)).toBe('<p>Start</p>')
  })
})

describe('a save naming who changed the text', () => {
  const ANN = '/_api/_/users/ann'
  const BOB = '/_api/_/users/bob'

  test('a content write names the people its owner worked out, signed as its cookie\'s user for the path and version it goes to, and the API keeps them', async () => {
    const world = await drafted()
    world.world.contributors = [ANN, BOB]
    world.write('<p>Start more again</p>')
    const base = world.room.saved.snapshot

    const outcome = await world.save()
    const [write] = world.writes()

    expect([outcome, write!.signed && [write!.signed.htu, write!.signed.if_match, write!.signed.sub, write!.signed.contributors], world.api.signed.map(({ iri, contributors }) => [iri, contributors]), Y.equalSnapshots(world.heard.named[0]!.base, base), Y.equalSnapshots(world.heard.named[0]!.now, Y.snapshot(world.doc))]).toEqual(['saved', [D, '"1"', '/_api/_/users/alice', [ANN, BOB]], [[D, [ANN, BOB]]], true, true])
  })

  test('a save sent again after a 412 and an adopt names the same people, signed again for the draft\'s path and version', async () => {
    const world = await createSavingWorld()
    world.world.contributors = [ANN]
    world.api.draft = { iri: D, html: '<p>Start</p>', version: 4 }
    world.api.draftState = { state: blobOf(world.room.saved.y, texts.hash('<p>Start</p>')), htmlHash: texts.hash('<p>Start</p>'), version: 2, forVersion: 4 }
    world.write('<p>Start more</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().map(({ signed }) => [signed?.htu, signed?.if_match, signed?.contributors]), world.heard.named.length]).toEqual(['saved', [[P, '"1"', [ANN]], [D, '"4"', [ANN]]], 1])
  })

  test('a signed save the API refuses the claim of is failed once in the bar, logged as signed with the API\'s reason, and never sent again without it', async () => {
    const world = await drafted()
    world.world.contributors = [ANN]
    world.api.users.alice = '/_api/_/users/someone-else'
    world.write('<p>Start more again</p>')

    const outcome = await world.save()

    expect([outcome, world.writes().map(({ status, signed }) => [status, !!signed]), world.heard.reports.filter(([kind]) => kind === 'failed'), world.heard.logs.filter(({ event }) => event === 'invalid').map(({ fields }) => fields)]).toEqual(['failed', [[400, true]], [['failed', 400, 'alice']], [{ status: 400, reason: 'contributors_claim_refused', signed: true }]])
  })

  test('a save naming nobody carries no header', async () => {
    const world = await drafted()
    world.write('<p>Start more again</p>')

    expect([await world.save(), world.writes().map(({ signed }) => signed)]).toEqual(['saved', [undefined]])
  })

  test('a save of the state alone never asks whom it names', async () => {
    const world = await drafted()
    world.doc.transact(() => world.doc.getMap('other').set('mark', 1), { source: 'window' })

    expect([await world.save(), world.heard.named.length]).toEqual(['saved', 0])
  })

  test('only a save asked to wait for its people waits for them', async () => {
    const world = await drafted()
    world.write('<p>Start more again</p>')
    await world.save()
    world.write('<p>Start more once more</p>')
    await world.save(world.alice, { wait: true })

    expect(world.heard.named.map(({ wait }) => wait)).toEqual([false, true])
  })

  test('a save that an op makes stale while it waits for its people goes no further, and is tried again later', async () => {
    const world = await drafted()
    let named = () => {}
    world.world.naming = new Promise<void>(resolve => named = resolve)
    world.write('<p>Start more again</p>')

    const saving = world.save(world.alice, { wait: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    world.lockOp()
    named()

    expect([await saving, world.writes().length, world.heard.later]).toEqual(['failed', 0, [world.alice]])
  })
})

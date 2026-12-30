import { describe, expect, test } from 'vitest'
import type { Answer, WriteRequest } from '../linking/relay-write'
import type { Fresh } from '../owner/core'
import type { Row } from '../text/state-row'
import { createApiWrites } from './api-writes'
import { guardsOf } from '../owner/term'
import type { WriteOf } from './api-writes'
import type { Holder } from './proxy'

const D = '/_api/component/html_contents/1-draft-1'
const ROW = '/_/collaboration_states/9'
const NEAR: Holder = { server: 'a', conn: 'c-1' }
const FAR: Holder = { server: 'b', conn: 'c-2' }
const body = { state: 'ours', htmlHash: '#<p>A</p>', forVersion: 3 }
const rowWrite: WriteRequest = { kind: 'writeRow', iri: D, row: ROW, ifMatch: '"4"', background: true, body }
const create: WriteRequest = { kind: 'createRow', iri: D, background: true, body }
const row = (more: Partial<Row> = {}) => ({ iri: ROW, version: 5, state: 'ours', htmlHash: '#<p>A</p>', forVersion: 3, ...more }) as Row
const fresh = (more: Partial<Extract<Fresh, { gone: false }>> = {}): Fresh => ({ gone: false, iri: D, draft: true, version: 3, html: '<p>A</p>', row: row(), item: {}, ...more })
const before = fresh({ row: row({ version: 4, state: 'before' }) })
const content: WriteRequest = { kind: 'write', iri: D, ifMatch: '"3"', background: true, body: { html: '<p>B</p>', collaborationStates: { html: { state: 'ours', htmlHash: '#<p>B</p>' } } } }
const alone: WriteRequest = { kind: 'write', iri: D, ifMatch: '"3"', background: true, body: { html: '<p>B</p>' } }

type Answering = (request: WriteRequest, holder: Holder) => Answer | Promise<Answer>

function world(answers: Answering[], reads: (() => Fresh | Promise<Fresh>)[] = [], term = { holds: true }) {
  const sent: { request: WriteRequest, holder: Holder }[] = []
  let readBacks = 0
  const writes = createApiWrites({
    term: guardsOf(() => term.holds),
    send: async (request, holder) => {
      sent.push({ request, holder })
      return answers.shift()!(request, holder)
    },
    readers: () => [NEAR, FAR],
    same: (one, other) => one?.replaceAll('<br />', '<br>') === other?.replaceAll('<br />', '<br>'),
  })
  const of = (more: Partial<WriteOf> = {}): WriteOf => ({
    request: rowWrite,
    state: 'ours',
    htmlHash: '#<p>A</p>',
    resend: true,
    readBack: async () => {
      readBacks++
      return reads.shift()!()
    },
    ...more,
  })
  return { writes, of, sent, term, readBacks: () => readBacks }
}

const status = (code: number, more: Omit<Answer, 'status'> = {}): Answering => () => ({ status: code, ...more })

describe('the API writes', () => {
  test('a write that fails for any reason but the term ending fails with it', async () => {
    const failing = world([() => {
      throw new Error('a bug')
    }])

    await expect(failing.writes.write(failing.of(), 'any')).rejects.toThrow('a bug')
  })

  test('a write with no answer has landed when its row holds its state for the version just read and that version\'s HTML', async () => {
    const landed = world([status(0)], [() => fresh()])
    const otherHash = world([status(0)], [() => fresh({ row: row({ htmlHash: '#<p>B</p>' }) })])
    const otherVersion = world([status(0)], [() => fresh({ row: row({ forVersion: 2 }) })])

    expect([
      await landed.writes.write(landed.of(), 'any'),
      landed.sent.length,
      (await otherHash.writes.write(otherHash.of({ resend: false }), 'any')).is,
      (await otherVersion.writes.write(otherVersion.of({ resend: false }), 'any')).is,
    ]).toEqual([{ is: 'landed', body: undefined, fresh: fresh() }, 1, 'unknown', 'unknown'])
  })

  test('a row holding our state for a version whose HTML moved on is a change from outside, never a landing', async () => {
    const movedOn = fresh({ version: 4, html: '<p>Theirs</p>' })
    const { writes, of } = world([status(0)], [() => movedOn])

    expect(await writes.write(of({ resend: false }), 'any')).toEqual({ is: 'unknown', fresh: movedOn })
  })

  test('a content write with no answer has landed when its row holds its state for the version it made, whatever HTML the API stored for it', async () => {
    const made = fresh({ version: 4, html: '<p>B cleaned</p>', row: row({ htmlHash: '#<p>B</p>', forVersion: 4 }) })
    const behind = fresh({ version: 4, html: '<p>B</p>', row: row({ htmlHash: '#<p>B</p>', forVersion: 3 }) })
    const theirs = fresh({ version: 4, html: '<p>B</p>', row: row({ state: 'theirs', htmlHash: '#<p>B</p>', forVersion: 4 }) })
    const write = { request: content, htmlHash: '#<p>B</p>', html: '<p>B</p>', resend: false }
    const results = await Promise.all([made, behind, theirs].map((read) => {
      const { writes, of } = world([status(0)], [() => read])
      return writes.write(of(write), NEAR)
    }))

    expect(results).toEqual([{ is: 'landed', body: undefined, fresh: made }, { is: 'unknown', fresh: behind }, { is: 'unknown', fresh: theirs }])
  })

  test('a content write of the HTML alone with no answer has landed once a version moved on from the one it went to holds its HTML, its row as it was', async () => {
    const moved = fresh({ version: 4, html: '<p>B</p>' })
    const drafted = fresh({ iri: `${D}-2`, version: 3, html: '<p>B</p>', row: undefined })
    const write = { request: alone, htmlHash: '#<p>B</p>', html: '<p>B</p>', resend: false }
    const results = await Promise.all([moved, drafted].map((read) => {
      const { writes, of } = world([status(0)], [() => read])
      return writes.write(of(write), NEAR)
    }))

    expect(results).toEqual([{ is: 'landed', body: undefined, fresh: moved }, { is: 'landed', body: undefined, fresh: drafted }])
  })

  test('a content write of the HTML alone with no answer has landed once a version moved on from the one it went to holds its HTML in the API\'s own form, sent once', async () => {
    const moved = fresh({ version: 4, html: '<p>B<br />C</p>' })
    const { writes, of, sent } = world([status(0)], [() => moved])

    expect([await writes.write(of({ request: alone, htmlHash: '#<p>B<br>C</p>', html: '<p>B<br>C</p>', resend: true }), NEAR), sent.length]).toEqual([{ is: 'landed', body: undefined, fresh: moved }, 1])
  })

  test('a content write of the HTML alone with no answer, read at the version it went to, never landed and is sent again over it, even when it held that HTML already, and one read at a version moved on to other HTML is left for its caller to judge', async () => {
    const again = world([status(0), status(200, { body: { '@id': D } })], [() => fresh()])
    const sameHtml = world([status(0), status(200, { body: { '@id': D } })], [() => fresh({ html: '<p>B</p>' })])
    const otherHtml = fresh({ version: 4, html: '<p>C</p>' })
    const theirs = world([status(0)], [() => otherHtml])
    const write = { request: alone, htmlHash: '#<p>B</p>', html: '<p>B</p>', resend: true }

    expect([
      await again.writes.write(again.of(write), NEAR),
      again.sent.map(({ request, holder }) => [request.ifMatch, holder.conn]),
      await sameHtml.writes.write(sameHtml.of(write), NEAR),
      sameHtml.sent.length,
      await theirs.writes.write(theirs.of({ ...write, resend: false }), NEAR),
    ]).toEqual([{ is: 'landed', body: { '@id': D } }, [['"3"', 'c-1'], ['"3"', 'c-1']], { is: 'landed', body: { '@id': D } }, 2, { is: 'unknown', fresh: otherHtml }])
  })

  test('a write its holder answers was too late to send is unsent on a first try, and still unknown after a try with no answer', async () => {
    const late = { body: { reason: 'late' } }
    const first = world([status(421, late)])
    const after = world([status(0), status(421, late)], [() => fresh(), () => fresh()])
    const write = { request: alone, htmlHash: '#<p>B</p>', html: '<p>B</p>', resend: true }

    expect([
      await first.writes.write(first.of(write), NEAR),
      await after.writes.write(after.of(write), NEAR),
      after.readBacks(),
    ]).toEqual([{ is: 'unsent', reason: 'late' }, { is: 'unknown', fresh: fresh() }, 2])
  })

  test('a write with no answer that its row doesn\'t hold is sent again at once over the same version, when it may be', async () => {
    const again = world([status(0), status(200, { body: { '@id': ROW } })], [() => before])
    const once = world([status(0)], [() => before])
    const tried = world([status(0), status(0), status(0), status(0)], [() => before, () => before, () => before, () => before])

    expect([
      await again.writes.write(again.of(), 'any'),
      again.sent.map(({ request }) => request.ifMatch),
      await once.writes.write(once.of({ resend: false }), 'any'),
      once.sent.length,
      (await tried.writes.write(tried.of(), 'any')).is,
      tried.sent.length,
    ]).toEqual([{ is: 'landed', body: { '@id': ROW } }, ['"4"', '"4"'], { is: 'unknown', fresh: before }, 1, 'unknown', 3])
  })

  test('a row write the API failed on is read back and sent again over the same version, as one with no answer, but a content write it failed on is answered', async () => {
    const again = world([status(503), status(200, { body: { '@id': ROW } })], [() => before])
    const landed = world([status(500)], [() => fresh()])
    const content = world([status(503)])

    expect([
      await again.writes.write(again.of(), 'any'),
      again.sent.map(({ request }) => request.ifMatch),
      await landed.writes.write(landed.of(), 'any'),
      await content.writes.write(content.of({ request: { kind: 'write', iri: D, ifMatch: '"3"', background: true, body: { html: '<p>A</p>' } } }), NEAR),
      content.readBacks(),
    ]).toEqual([{ is: 'landed', body: { '@id': ROW } }, ['"4"', '"4"'], { is: 'landed', body: undefined, fresh: fresh() }, { is: 'answered', answer: { status: 503 } }, 0])
  })

  test('a write sent again and refused because its first try landed is read back as landed, even through another holder', async () => {
    const late = world([status(0), status(412)], [() => before, () => fresh()])
    const theirs = fresh({ row: row({ version: 6, state: 'theirs' }) })
    const lost = world([status(0), status(412)], [() => before, () => theirs])
    const refused = world([status(412)])

    expect([
      await late.writes.write(late.of(), 'any'),
      late.sent.map(({ holder }) => holder),
      await lost.writes.write(lost.of(), 'any'),
      await refused.writes.write(refused.of(), 'any'),
      refused.readBacks(),
    ]).toEqual([{ is: 'landed', body: undefined, fresh: fresh() }, [NEAR, FAR], { is: 'answered', answer: { status: 412 } }, { is: 'answered', answer: { status: 412 } }, 0])
  })

  test('a write sent again and refused, whose row a re-read shows holding its state though the version moved on since, is unknown, never refused', async () => {
    const movedOn = fresh({ version: 4, html: '<p>A</p><p>B</p>' })
    const { writes, of } = world([status(0), status(412)], [() => before, () => movedOn])

    expect(await writes.write(of(), 'any')).toEqual({ is: 'unknown', fresh: movedOn })
  })

  test('a content write with no answer never goes through another holder, even when its holder then can\'t send it', async () => {
    const write = { request: { kind: 'write', iri: D, ifMatch: '"3"', background: true, body: { html: '<p>A</p>' } } as WriteRequest }
    const unsent = world([status(421, { body: { reason: 'closed' } })])
    const closed = world([status(0), status(421, { body: { reason: 'closed' } })], [() => before, () => before])

    expect([
      await unsent.writes.write(unsent.of(write), NEAR),
      await closed.writes.write(closed.of(write), FAR),
      [...unsent.sent, ...closed.sent].map(({ holder }) => holder),
      closed.readBacks(),
    ]).toEqual([{ is: 'unsent', reason: 'closed' }, { is: 'unknown', fresh: before }, [NEAR, FAR, FAR], 2])
  })

  test('a row write its holder never sent goes through the next holder, but one its holder refused never does', async () => {
    const moved = world([status(421, { body: { reason: 'closed' } }), status(200, { body: { '@id': ROW } })])
    const nobody = world([status(421, { body: { reason: 'closed' } }), status(421, { body: { reason: 'refused' } })])
    const refused = world([status(403)])

    expect([
      await moved.writes.write(moved.of(), 'any'),
      moved.sent.map(({ holder }) => holder),
      await nobody.writes.write(nobody.of(), 'any'),
      await refused.writes.write(refused.of(), 'any'),
      refused.sent.length,
    ]).toEqual([{ is: 'landed', body: { '@id': ROW } }, [NEAR, FAR], { is: 'unsent', reason: 'refused' }, { is: 'answered', answer: { status: 403 } }, 1])
  })

  test('a create with no answer, or refused, is read back, never created again', async () => {
    const none = fresh({ row: undefined })
    const theirs = fresh({ row: row({ state: 'theirs' }) })
    const lost = world([status(0)], [() => none])
    const raced = world([status(422, { body: { violations: [{ propertyPath: 'component' }] } })], [() => theirs])
    const repeated = world([status(422)], [() => fresh()])
    const failed = world([status(500)], [() => theirs])

    expect([
      await lost.writes.write(lost.of({ request: create, resend: false }), 'any'),
      lost.sent.map(({ request }) => request.kind),
      await raced.writes.write(raced.of({ request: create, resend: false }), 'any'),
      await repeated.writes.write(repeated.of({ request: create, resend: false }), 'any'),
      await failed.writes.write(failed.of({ request: create, resend: false }), 'any'),
      [raced, repeated, failed].map(({ sent }) => sent.length),
    ]).toEqual([{ is: 'unknown', fresh: none }, ['createRow'], { is: 'unknown', fresh: theirs }, { is: 'landed', body: undefined, fresh: fresh() }, { is: 'unknown', fresh: theirs }, [1, 1, 1]])
  })

  test('an answer that comes after the term ended is never taken', async () => {
    const term = { holds: true }
    const answered = world([() => {
      term.holds = false
      return { status: 200, body: { '@id': ROW } }
    }], [], term)
    const readTerm = { holds: true }
    const readBack = world([status(0), status(200)], [() => {
      readTerm.holds = false
      return fresh()
    }], readTerm)
    const ended = world([status(200)], [], { holds: false })

    expect([
      await answered.writes.write(answered.of(), 'any'),
      await readBack.writes.write(readBack.of(), 'any'),
      readBack.sent.length,
      await ended.writes.write(ended.of(), NEAR),
      ended.sent.length,
    ]).toEqual([{ is: 'stopped' }, { is: 'stopped' }, 1, { is: 'stopped' }, 0])
  })
})

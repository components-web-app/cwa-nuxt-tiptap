import { describe, expect, test } from 'vitest'
import { createOpEntry, readOpRequest } from './entry'
import { createOwnerSite, LIVE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { answersLocks, heardOn, restore } from '../../../../test/utils/owner-ops'

function entryOn(site: OwnerSite, at: string) {
  let made = 0
  const entry = createOpEntry({ relay: site.server(at).owning.relay, clock: site.clock.for(at), newId: () => `${at}-entry-${++made}` })
  site.told.push((conn, message) => entry.tell(conn, message))
  return (body: Parameters<typeof entry.handle>[0]['body'], { cookie = 'admin', closed = new Promise(() => {}) }: { cookie?: string, closed?: Promise<unknown> } = {}) => {
    let answer: unknown
    entry.handle({ text: site.text, iri: LIVE, cookie, body, closed }).then(result => answer = result)
    return () => answer
  }
}

async function ready() {
  const site = await createOwnerSite()
  answersLocks(await site.open('a', 'alice'))
  await site.advance(1000)
  return { site, heard: heardOn(site) }
}

describe('the entry route', () => {
  test('a start over the route is answered at `go`, and its done once the op unlocks, whatever room the request names', async () => {
    const { site } = await ready()
    const send = entryOn(site, 'b')
    const started = send({ type: 'start', opId: 'op-1', op: restore() })
    await site.advance(2000)
    site.api.live = { html: '<p>Earlier</p>', version: site.api.live.version + 1 }
    const done = send({ type: 'done', opId: 'op-1', ok: true, epoch: 5 })
    await site.advance(2000)

    expect([started(), done(), site.stored()]).toEqual([{ go: true }, { done: true }, '<p>Earlier</p>'])
  })

  test('the open start request counts as a connection: with nobody else there, the op runs on its cookie', async () => {
    const site = await createOwnerSite()
    const send = entryOn(site, 'b')
    const started = send({ type: 'start', opId: 'op-1', op: restore() })
    await site.advance(2000)

    expect([started(), site.owners(), site.calls.every(({ request }) => request.headers.cookie === 'admin')]).toEqual([{ go: true }, ['b'], true])
  })

  test('a start whose request closes before `go` is aborted', async () => {
    const { site, heard } = await ready()
    const bob = await site.open('b', 'bob')
    bob.heard = message => message.type === 'lock' && site.clock.after(1000, () => bob.send({ type: 'locked', opId: message.opId }))
    let close = () => {}
    const started = send()
    function send() {
      return entryOn(site, 'b')({ type: 'start', opId: 'op-1', op: restore() }, { closed: new Promise<void>(resolve => close = resolve) })
    }
    await site.advance(200)
    close()
    await site.advance(3000)

    expect([started(), heard.of('go'), heard.of('unlock').map(({ epochs }) => Object.values(epochs))]).toEqual([{ fail: 'closed' }, [], [[0]]])
  })
})

describe('a plain request to start or finish an action', () => {
  const start = (op: object) => ({ iri: LIVE, field: 'html', epoch: 2, body: { type: 'start', opId: 'op-1', op } })

  test('is read for a publish, a delete or a restore, with the room\'s epoch', () => {
    const read = ['publish', 'delete', 'restore'].map(kind => readOpRequest(start({ kind, iri: LIVE, targetIri: LIVE }))?.body)

    expect(read).toEqual(['publish', 'delete', 'restore'].map(kind => ({ type: 'start', opId: 'op-1', op: { kind, iri: LIVE, targetIri: LIVE }, epoch: 2 })))
  })

  test('an unknown action kind is refused', () => {
    expect([readOpRequest(start({ kind: 'handoff', room: `site.test${LIVE}#html@0` })), readOpRequest(start({ kind: 'moved', room: `site.test${LIVE}#html@0` }))]).toEqual([undefined, undefined])
  })

  test('a finish is read with its outcome, and anything else, or a field or text not named plainly, is refused', () => {
    const done = { iri: LIVE, field: 'html', body: { type: 'done', opId: 'op-1', ok: false } }

    expect([
      readOpRequest(done)?.body,
      readOpRequest({ ...done, body: { type: 'locked', opId: 'op-1' } }),
      readOpRequest({ ...done, field: 'html.x' }),
      readOpRequest({ ...done, iri: 'https://elsewhere.test/component/1' }),
      readOpRequest({ ...done, epoch: -1 }),
      readOpRequest(undefined),
    ]).toEqual([{ type: 'done', opId: 'op-1', ok: false, epoch: 0 }, undefined, undefined, undefined, undefined, undefined])
  })
})

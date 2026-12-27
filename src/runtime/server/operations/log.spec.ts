import { describe, expect, test } from 'vitest'
import { DRAFT, LIVE, publish, restore } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'

const SECRET = 'cookie=secret-session'

function logged(world: ReturnType<typeof ready>['world']) {
  return world.logs.map(({ event, fields }) => [event, fields?.op, fields?.kind, fields?.reason])
}

describe('the log', () => {
  test('lock, cut, unlock and abort are logged with the op, its kind and the reason', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.hold = true
    world.peers.get('b')!.type('<p>Start late</p>')
    world.start(restore())
    await world.advance(5000)
    world.peers.get('b')!.hold = false
    world.peers.get('b')!.deliver()
    world.saving = async () => 'failed'
    world.peers.get('a')!.type('<p>Start more</p>')
    world.start(restore(), { opId: 'op-2' })
    await world.advance(5000)

    expect(logged(world)).toEqual([
      ['lock', 'op-1', 'restore', undefined],
      ['cut', 'op-1', 'restore', undefined],
      ['unlock', 'op-1', 'restore', undefined],
      ['lock', 'op-2', 'restore', undefined],
      ['abort', 'op-2', 'restore', 'failed'],
      ['unlock', 'op-2', 'restore', undefined],
    ])
  })

  test('every lock logged has its unlock logged, an aborted one\'s too', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.start(restore())
    await world.advance(5000)
    world.peers.get('b')!.silent = false
    world.start(restore(), { opId: 'op-2' })
    await world.advance(5000)
    const opsOf = (event: string) => world.logs.filter(entry => entry.event === event).map(({ fields }) => fields?.op)

    expect([opsOf('lock'), opsOf('unlock'), opsOf('abort')]).toEqual([['op-1', 'op-2'], ['op-1', 'op-2'], ['op-1']])
  })

  test('nothing logged ever holds the text, its HTML, a Yjs update or a cookie', async () => {
    const { world, pipeline } = ready({ draft: DRAFT, html: '<p>Private words</p>' })
    world.state.typist = { server: 'a', conn: SECRET }
    world.peers.get('a')!.type('<p>Private words typed</p>')
    world.onGo = (opId, person) => {
      world.api.set(LIVE, { draft: false, version: 2, html: '<p>Private words published</p>' })
      world.api.delete(DRAFT)
      world.done(opId, true, person)
    }
    world.start(publish(), { conn: SECRET, person: SECRET })
    await world.advance(3000)
    pipeline.outside({ gone: false, iri: LIVE, draft: false, version: 3, html: '<p>Private outside</p>', row: undefined, item: {} })
    pipeline.outside({ gone: false, iri: LIVE, draft: false, version: 4, html: '<p>Private outside</p>', row: undefined, item: {} })
    await world.advance(3000)
    const values = world.logs.flatMap(({ event, fields }) => [event, ...Object.values(fields ?? {})])

    expect([values.length > 0, values.filter(value => typeof value === 'string' && /private|secret|<p>/i.test(value)), values.filter(value => typeof value === 'object' && value !== null)]).toEqual([true, [], []])
  })
})

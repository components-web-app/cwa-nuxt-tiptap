import { expect, test } from 'vitest'
import type { OwnerCore, SaverDeps } from '../owner/core'
import type { createRequests } from '../owner/requests'
import type { Holder } from './proxy'

type Requests = ReturnType<typeof createRequests>

const holder: Holder = { server: 'a', conn: 'c-1' }

function sendsOnlyReads(requests: Requests, core: OwnerCore, saver: SaverDeps) {
  requests.as({ kind: 'read', iri: '/c/1', background: true }, holder)
  requests.any({ kind: 'rows', iri: '/c/1', background: true })
  core.request({ kind: 'history', iri: '/c/1', background: true }, '/c/1')
  saver.request({ kind: 'read', iri: '/c/1', background: true }, '/c/1', holder)
  // @ts-expect-error
  requests.as({ kind: 'write', iri: '/c/1', background: true }, holder)
  // @ts-expect-error
  requests.any({ kind: 'writeRow', iri: '/c/1', background: true })
  // @ts-expect-error
  core.request({ kind: 'createRow', iri: '/c/1', background: true }, '/c/1')
  // @ts-expect-error
  saver.request({ kind: 'write', iri: '/c/1', background: true }, '/c/1', holder)
}

test('the owner\'s requests, its core and its saver send only reads, so a write goes to the API only through the API writes', () => {
  expect(sendsOnlyReads).toBeTypeOf('function')
})

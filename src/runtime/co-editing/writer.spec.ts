import { describe, expect, test } from 'vitest'
import { writerFor } from './writer'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'
const ANN = { user: { id: '/users/ann' }, name: 'Ann', isSelf: false }

function writers(metadata: Record<string, unknown>, peers = [ANN]) {
  return writerFor({
    metadataOf: iri => metadata[iri],
    iri: () => DRAFT,
    liveIri: () => LIVE,
    peers: () => peers,
    ownUserId: () => '/users/me',
  })
}

describe('who made the write a version names', () => {
  test('nobody is known when the version does not match the last write, or nobody wrote', () => {
    const known = writers({ [DRAFT]: { version: 3, lastWrite: { userId: '/users/ann' } }, [LIVE]: { version: 1, lastWrite: {} } })

    expect([known.writerOf(`${DRAFT} 2`), known.writerOf('l 1'), known.writerOf('/elsewhere 1')]).toEqual([undefined, undefined, undefined])
  })

  test('an id starting with l reads the live component\'s last write', () => {
    const known = writers({ [LIVE]: { version: 4, lastWrite: { userId: '/users/ann' } }, [DRAFT]: { version: 4, lastWrite: { userId: '/users/me' } } })

    expect(known.writerOf('l 4')).toEqual({ self: false, user: { id: '/users/ann', name: 'Ann', isSelf: false } })
  })

  test('your own write is yours', () => {
    const known = writers({ [DRAFT]: { version: 2, lastWrite: { userId: '/users/me' } } }, [])

    expect(known.writerOf(`${DRAFT} 2`)).toEqual({ self: true })
  })

  test('another admin is named from the peers, and left unnamed when not among them', () => {
    const known = writers({ [DRAFT]: { version: 2, lastWrite: { userId: '/users/ann' } }, [LIVE]: { version: 1, lastWrite: { userId: '/users/bob' } } })

    expect([known.writerOf(`${DRAFT} 2`), known.writerOf('l 1')]).toEqual([{ self: false, user: { id: '/users/ann', name: 'Ann', isSelf: false } }, { self: false }])
  })

  test('the last write is the live component\'s, or the text\'s own when the live one has none', () => {
    const live = writers({ [LIVE]: { version: 1, lastWrite: { userId: '/users/bob' } }, [DRAFT]: { version: 2, lastWrite: { userId: '/users/ann' } } })
    const own = writers({ [LIVE]: { version: 1 }, [DRAFT]: { version: 2, lastWrite: { userId: '/users/ann' } } })

    expect([live.lastWrite(), own.lastWrite()]).toEqual([{ version: 1, userId: '/users/bob' }, { version: 2, userId: '/users/ann' }])
  })
})

import { describe, expect, test } from 'vitest'
import { writerFor } from './writer'

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'
const ANN = { user: { id: '/users/ann' }, name: 'Ann', isSelf: false }

function writers(metadata: Record<string, unknown>, peers = [ANN]) {
  return writerFor({
    metadataOf: iri => metadata[iri],
    iri: () => DRAFT,
    peers: () => peers,
    ownUserId: () => '/users/me',
  })
}

describe('who made the write a version names', () => {
  test('nobody is known when the version does not match the last write, or nobody wrote', () => {
    const known = writers({ [DRAFT]: { version: 3, lastWrite: { userId: '/users/ann' } }, [LIVE]: { version: 1, lastWrite: {} } })

    expect([known.writerOf(`${DRAFT} 2`), known.writerOf(`${LIVE} 2`), known.writerOf('/elsewhere 1')]).toEqual([undefined, undefined, undefined])
  })

  test('an id reads the last write of the version whose IRI it names, so the live version and its draft never share one', () => {
    const known = writers({ [LIVE]: { version: 4, lastWrite: { userId: '/users/ann' } }, [DRAFT]: { version: 4, lastWrite: { userId: '/users/me' } } })

    expect([known.writerOf(`${LIVE} 4`), known.writerOf(`${DRAFT} 4`)]).toEqual([{ self: false, user: { id: '/users/ann', name: 'Ann', isSelf: false } }, { self: true }])
  })

  test('your own write is yours', () => {
    const known = writers({ [DRAFT]: { version: 2, lastWrite: { userId: '/users/me' } } }, [])

    expect(known.writerOf(`${DRAFT} 2`)).toEqual({ self: true })
  })

  test('another admin is named from the peers, and left unnamed when not among them', () => {
    const known = writers({ [DRAFT]: { version: 2, lastWrite: { userId: '/users/ann' } }, [LIVE]: { version: 1, lastWrite: { userId: '/users/bob' } } })

    expect([known.writerOf(`${DRAFT} 2`), known.writerOf(`${LIVE} 1`)]).toEqual([{ self: false, user: { id: '/users/ann', name: 'Ann', isSelf: false } }, { self: false }])
  })

  test('the last write is that of the version the text edits, never the live one beside it', () => {
    const known = writers({ [LIVE]: { version: 1, lastWrite: { userId: '/users/bob' } }, [DRAFT]: { version: 2, lastWrite: { userId: '/users/ann' } } })

    expect(known.lastWrite()).toEqual({ version: 2, userId: '/users/ann' })
  })
})

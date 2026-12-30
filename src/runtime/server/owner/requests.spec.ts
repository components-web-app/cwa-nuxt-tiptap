import { describe, expect, test } from 'vitest'
import type { Answer } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import type { Holder } from '../saving/proxy'
import { createPeople } from './people'
import { createRequests } from './requests'
import { guardsOf, Stopped } from './term'

function world(answers: Record<string, Answer>, acting = () => true) {
  const term = { ...guardsOf(acting), term: 4 }
  const people = createPeople({ server: 'a', clock: { now: () => 0 }, here: () => [{ server: 'a', conn: 'a1' }] })
  people.here('b', { b1: 'room' })
  people.here('c', { c1: 'room' })
  const tried: string[] = []
  const closed: string[] = []
  const requests = createRequests({ server: 'a', people, closed: (conn) => {
    closed.push(conn)
    people.closed(conn)
  }, term, proxy: { send: async (holder: Holder, _build, term) => {
    tried.push(`${holder.conn}@${term}`)
    return answers[holder.conn] ?? { status: 200 }
  } }, same: (one, other) => one === other })
  return { requests, people, tried, closed }
}

const read = { kind: 'read' as const, iri: '/c/1', background: true }

describe('the owner\'s requests', () => {
  test('go through this server\'s connection first, with the owner\'s term', async () => {
    const { requests, tried } = world({})

    expect([(await requests.any(read)).status, tried]).toEqual([200, ['a1@4']])
  })

  test('move on past a holder that refuses, or another server\'s that never answers, to the next', async () => {
    const { requests, tried } = world({ a1: { status: MISDIRECTED }, b1: { status: 0 } })

    expect([(await requests.any(read)).status, tried]).toEqual([200, ['a1@4', 'b1@4', 'c1@4']])
  })

  test('stop at the first real answer, a refusal from the API included', async () => {
    const { requests, tried } = world({ a1: { status: 403 } })

    expect([(await requests.any(read)).status, tried]).toEqual([403, ['a1@4']])
  })

  test('a lost answer from this server is an answer, never tried elsewhere', async () => {
    const { requests, tried } = world({ a1: { status: 0 } })

    expect([(await requests.any(read)).status, tried]).toEqual([0, ['a1@4']])
  })

  test('a lost answer from this server\'s own connection never passes it over', async () => {
    const { requests, people } = world({ a1: { status: 0 } })
    await requests.any(read)
    await requests.any(read)

    expect(people.readers()[0]).toEqual({ server: 'a', conn: 'a1' })
  })

  test('send nothing once the owner can\'t act', async () => {
    const { requests, tried } = world({}, () => false)

    expect([await requests.any(read).catch(error => error instanceof Stopped), tried]).toEqual([true, []])
  })

  test('a read\'s answer that comes after the term ended is never taken', async () => {
    let holds = true
    const { requests } = world({ a1: { status: 200 } }, () => holds)
    const asked = requests.as(read, { server: 'a', conn: 'a1' })
    holds = false

    expect(await asked.catch(error => error instanceof Stopped)).toBe(true)
  })

  test('a holder whose connection closed is never asked again, and one that twice never answered is passed over', async () => {
    const { requests, people } = world({ a1: { status: MISDIRECTED, body: { reason: 'closed' } }, b1: { status: 0 } })
    await requests.any(read)
    await requests.as(read, { server: 'b', conn: 'b1' })

    expect(people.readers()).toEqual([{ server: 'c', conn: 'c1' }])
  })

  test('a request answered closed closes that connection for the whole owner, its claims as well as its people, through the owner\'s one callback', async () => {
    const { requests, closed } = world({ a1: { status: MISDIRECTED, body: { reason: 'closed' } }, b1: { status: MISDIRECTED, body: { reason: 'refused' } } })
    await requests.any(read)

    expect(closed).toEqual(['a1'])
  })

  test('hearing from a server again makes its holders usable again', async () => {
    const answers: Record<string, Answer> = { b1: { status: 0 } }
    const { requests, people } = world(answers)
    await requests.as(read, { server: 'b', conn: 'b1' })
    await requests.as(read, { server: 'b', conn: 'b1' })
    delete answers.b1
    await requests.as(read, { server: 'b', conn: 'b1' })

    expect(people.readers().map(({ conn }) => conn)).toEqual(['a1', 'b1', 'c1'])
  })
})

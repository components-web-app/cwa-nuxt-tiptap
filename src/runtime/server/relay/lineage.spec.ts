import { describe, expect, test } from 'vitest'
import { createLineage } from './lineage'

const room = (gen: number) => `site.test/_api/component/html_contents/1#html@${gen}`

function lineage(rooms: Record<string, number>) {
  const ended: [string, number][] = []
  const made = createLineage({ windows: () => Object.entries(rooms).map(([id, gen]) => ({ id, room: room(gen) })), end: (conn, gen) => ended.push([conn, gen]) })
  return { made, ended }
}

describe('a text\'s gen as one relay knows it', () => {
  test('a newer gen ends the windows on older ones with it', () => {
    const { made, ended } = lineage({ w1: 1, w2: 2 })

    made.learn(2)

    expect([ended, made.newerThan(room(1)), made.newerThan(room(2))]).toEqual([[['w1', 2]], 2, undefined])
  })

  test('a room the text moved down from ends its windows with the gen it moved to, and names it for a window that joins it later', () => {
    const { made, ended } = lineage({ w1: 5, w2: 2 })
    made.learn(7)
    ended.length = 0

    made.moved(room(5), 2)

    expect([ended, made.newest(), made.newerThan(room(2)), made.awayFrom(room(5)), made.awayFrom(room(2))]).toEqual([[['w1', 2]], 2, undefined, 2, undefined])
  })

  test('a room the text moved down from is its own again once its gen is learned', () => {
    const { made } = lineage({})
    made.moved(room(5), 2)
    made.moved(room(6), 2)

    made.learn(5)

    expect([made.awayFrom(room(5)), made.awayFrom(room(6))]).toEqual([undefined, 2])
  })
})

import { describe, expect, test } from 'vitest'
import { parseRoom, roomName } from './room-name'

const LIVE = '/_api/component/html_contents/1'

describe('the name of a text\'s room', () => {
  test('names the site, the text\'s published IRI, the field and the generation of its history', () => {
    expect(roomName({ site: 'example.com', iri: LIVE, field: 'html', gen: 3 })).toBe('example.com/_api/component/html_contents/1#html@3')
  })

  test('reads back as what it names', () => {
    const room = { site: 'shop.example.com:8443', iri: LIVE, field: 'title', gen: 0 }

    expect(parseRoom(roomName(room))).toEqual(room)
  })

  test('the same text on two sites is two rooms', () => {
    expect(roomName({ site: 'a.example.com', iri: LIVE, field: 'html', gen: 0 })).not.toBe(roomName({ site: 'b.example.com', iri: LIVE, field: 'html', gen: 0 }))
  })

  test('a text rebuilt from its HTML is another room, told apart by its generation alone', () => {
    const [old, now] = [parseRoom(roomName({ site: 'example.com', iri: LIVE, field: 'html', gen: 1 }))!, parseRoom(roomName({ site: 'example.com', iri: LIVE, field: 'html', gen: 2 }))!]

    expect([old.gen < now.gen, { ...old, gen: now.gen }]).toEqual([true, now])
  })

  test.each([
    ['no generation', 'example.com/_api/component/html_contents/1#html'],
    ['a generation that is not a whole number', 'example.com/_api/component/html_contents/1#html@1.5'],
    ['a negative generation', 'example.com/_api/component/html_contents/1#html@-1'],
    ['a generation with a leading zero', 'example.com/_api/component/html_contents/1#html@01'],
    ['no field', 'example.com/_api/component/html_contents/1#@1'],
    ['no text', 'example.com#html@1'],
    ['no site', '/_api/component/html_contents/1#html@1'],
    ['two fields', 'example.com/_api/component/html_contents/1#html#title@1'],
  ])('a name with %s is not a room', (_reason, name) => {
    expect(parseRoom(name)).toBeUndefined()
  })

  test.each([
    ['a site holding a slash', { site: 'example.com/x', iri: LIVE, field: 'html', gen: 1 }],
    ['a field holding an @', { site: 'example.com', iri: LIVE, field: 'ht@ml', gen: 1 }],
    ['a text that is not a path', { site: 'example.com', iri: 'html_contents/1', field: 'html', gen: 1 }],
    ['a negative generation', { site: 'example.com', iri: LIVE, field: 'html', gen: -1 }],
  ])('a room is never named from %s', (_reason, room) => {
    expect(() => roomName(room)).toThrow()
  })
})

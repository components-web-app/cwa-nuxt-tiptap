import { describe, expect, test } from 'vitest'
import { parseRoom, roomName } from './room-name'

const LIVE = '/_api/component/html_contents/1'
const DRAFT = '/_api/component/html_contents/1-draft-1'

describe('the name of a version\'s room', () => {
  test('names the site, the version, the field and the epoch', () => {
    expect(roomName({ site: 'example.com', iri: LIVE, field: 'html', epoch: 3 })).toBe('example.com/_api/component/html_contents/1#html@3')
  })

  test('reads back as what it names', () => {
    const room = { site: 'shop.example.com:8443', iri: DRAFT, field: 'title', epoch: 0 }

    expect(parseRoom(roomName(room))).toEqual(room)
  })

  test('the same version on two sites is two rooms', () => {
    expect(roomName({ site: 'a.example.com', iri: LIVE, field: 'html', epoch: 1 })).not.toBe(roomName({ site: 'b.example.com', iri: LIVE, field: 'html', epoch: 1 }))
  })

  test('an old epoch is another room of the same version, told apart by its epoch alone', () => {
    const [old, now] = [parseRoom(roomName({ site: 'example.com', iri: LIVE, field: 'html', epoch: 1 }))!, parseRoom(roomName({ site: 'example.com', iri: LIVE, field: 'html', epoch: 2 }))!]

    expect([old.epoch < now.epoch, { ...old, epoch: now.epoch }]).toEqual([true, now])
  })

  test.each([
    ['no epoch', 'example.com/_api/component/html_contents/1#html'],
    ['an epoch that is not a whole number', 'example.com/_api/component/html_contents/1#html@1.5'],
    ['a negative epoch', 'example.com/_api/component/html_contents/1#html@-1'],
    ['an epoch with a leading zero', 'example.com/_api/component/html_contents/1#html@01'],
    ['no field', 'example.com/_api/component/html_contents/1#@1'],
    ['no version', 'example.com#html@1'],
    ['no site', '/_api/component/html_contents/1#html@1'],
    ['two fields', 'example.com/_api/component/html_contents/1#html#title@1'],
    ['the old name of a text, with no site or epoch', '/_api/component/html_contents/1 html'],
  ])('a name with %s is not a room', (_reason, name) => {
    expect(parseRoom(name)).toBeUndefined()
  })

  test.each([
    ['a site holding a slash', { site: 'example.com/x', iri: LIVE, field: 'html', epoch: 1 }],
    ['a field holding an @', { site: 'example.com', iri: LIVE, field: 'ht@ml', epoch: 1 }],
    ['a version that is not a path', { site: 'example.com', iri: 'html_contents/1', field: 'html', epoch: 1 }],
    ['a negative epoch', { site: 'example.com', iri: LIVE, field: 'html', epoch: -1 }],
  ])('a room is never named from %s', (_reason, room) => {
    expect(() => roomName(room)).toThrow()
  })
})

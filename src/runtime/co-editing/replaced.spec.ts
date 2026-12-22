import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { askAboutReplaced, OUTSIDE } from './replaced'
import type { ConflictSaver, Replaced } from './replaced'

function window() {
  const doc = new Y.Doc()
  const saver = { conflict: vi.fn<ConflictSaver['conflict']>(), resolved: vi.fn() }
  const keep = vi.fn()
  const asker = askAboutReplaced(doc, saver, keep, userId => userId === '/_api/users/2' ? { id: userId, name: 'Ann', isSelf: false } : undefined)
  const replace = (replaced: Partial<Replaced> | undefined) => replaced ? doc.getMap(OUTSIDE).set('replaced', { id: 'l 2', html: '<p>Mine</p>', theirs: 'Theirs', asked: [doc.clientID], ...replaced }) : doc.getMap(OUTSIDE).delete('replaced')
  const answer = (choice: 'keepMine' | 'loadNew') => saver.conflict.mock.lastCall![0][choice]()
  return { doc, saver, keep, asker, replace, answer }
}

describe('a window asked about a change from outside that replaced its typing', () => {
  test('is asked only when it typed, with the text of the version from outside and the name of whoever made it, when known', () => {
    const typed = window()
    const other = window()

    const unknown = window()

    typed.replace({ by: '/_api/users/2' })
    other.replace({ asked: [typed.doc.clientID] })
    unknown.replace({ by: '/_api/users/9' })

    expect([typed.saver.conflict.mock.calls.map(([options]) => [options.user, options.value]), unknown.saver.conflict.mock.calls.map(([options]) => 'user' in options), other.saver.conflict.mock.calls.length, typed.asker.asking(), other.asker.asking()]).toEqual([[[{ id: '/_api/users/2', name: 'Ann', isSelf: false }, 'Theirs']], [false], 0, true, false])
  })

  test('sends keeping theirs to the site\'s server, and loading the new version sends nothing', () => {
    const keeping = window()
    const loading = window()
    keeping.replace({})
    loading.replace({})

    keeping.answer('keepMine')
    loading.answer('loadNew')

    expect([keeping.keep.mock.calls, loading.keep.mock.calls, keeping.asker.asking(), loading.asker.asking()]).toEqual([[['l 2']], [], false, false])
  })

  test('is not asked again about a change it answered, and is asked again about a newer one', () => {
    const { saver, replace, answer } = window()
    replace({})
    answer('loadNew')

    replace({ html: '<p>Mine, later</p>' })
    replace({ id: 'l 3' })

    expect(saver.conflict.mock.calls.length).toBe(2)
  })

  test('is asked again, about the newer version, when another change from outside comes before it answers', () => {
    const { saver, replace } = window()
    replace({})

    replace({ id: 'l 3', theirs: 'Newer' })

    expect(saver.conflict.mock.calls.map(([options]) => options.value)).toEqual(['Theirs', 'Newer'])
  })

  test('stops being asked, with nothing sent, once someone else kept theirs or the change is gone', () => {
    const kept = window()
    const gone = window()
    kept.replace({})
    gone.replace({})

    kept.replace({ kept: true })
    gone.replace(undefined)

    expect([kept.saver.resolved.mock.calls.length, gone.saver.resolved.mock.calls.length, kept.keep.mock.calls, kept.asker.asking()]).toEqual([1, 1, [], false])
  })

  test('closes its question when the text closes', () => {
    const { saver, replace, asker } = window()
    replace({})

    asker.stop()
    replace({ id: 'l 3' })

    expect([saver.resolved.mock.calls.length, saver.conflict.mock.calls.length]).toEqual([1, 1])
  })
})

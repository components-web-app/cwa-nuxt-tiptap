import { describe, expect, test, vi } from 'vitest'
import { askAboutReplaced } from './replaced'
import type { ConflictSaver, Writer } from './replaced'
import { createRecords, outsideOf, viewOf } from '../server/text/records'
import { createServerStates, setMine } from '../server/text/server-state'
import type { Replaced } from '../server/text/records'

let windows = 0

function window(writers = new Map<string, Writer>()) {
  const doc = { clientID: 7 + 100 * windows++ }
  const records = createRecords()
  const states = createServerStates(records)
  const saver = { conflict: vi.fn<ConflictSaver['conflict']>(), resolved: vi.fn() }
  const send = vi.fn()
  const waits: boolean[] = []
  const asker = askAboutReplaced(() => viewOf(records, states, '/live'), doc.clientID, saver, send, id => writers.get(id), on => (waits.at(-1) ?? false) === on || waits.push(on))
  const heard = (change: () => void) => {
    change()
    asker.check()
  }
  const replace = (replaced: Partial<Replaced> | undefined) => heard(() => replaced ? outsideOf(records).set('replaced', { id: '/component/1 2', htmls: [{ html: '<p>Mine</p>', asked: [doc.clientID] }], theirs: 'Theirs', asked: [doc.clientID], ...replaced }) : outsideOf(records).delete('replaced'))
  const answer = (choice: 'keepMine' | 'loadNew') => saver.conflict.mock.lastCall![0][choice]()
  const keep = { get mock() {
    return { calls: send.mock.calls.filter(([, keeps]) => keeps).map(([id]) => [id]) }
  } }
  const waiting = () => waits.at(-1) ?? false
  return { doc, records, states, heard, saver, send, keep, waits, waiting, asker, replace, answer }
}

describe('a window asked about a change from outside that replaced its typing', () => {
  test('is asked only when it typed, with the text of the version from outside and the name of whoever made it, when known', () => {
    const ann = { id: '/_api/users/2', name: 'Ann', isSelf: false }
    const typed = window(new Map([['/component/1 2', { self: false, user: ann }]]))
    const other = window()
    const unknown = window(new Map([['/component/1 2', { self: false }]]))

    typed.replace({})
    other.replace({ asked: [typed.doc.clientID] })
    unknown.replace({})

    expect([typed.saver.conflict.mock.calls.map(([options]) => [options.user, options.value]), unknown.saver.conflict.mock.calls.map(([options]) => 'user' in options), other.saver.conflict.mock.calls.length, typed.asker.asking(), other.asker.asking()]).toEqual([[[{ id: '/_api/users/2', name: 'Ann', isSelf: false }, 'Theirs']], [false], 0, true, false])
  })

  test('is not asked about a change its own person made, and stops being asked once it learns that it was', () => {
    const own = window(new Map([['/component/1 2', { self: true }]]))
    const writers = new Map<string, Writer>()
    const later = window(writers)
    own.replace({})
    later.replace({})
    const asked = later.asker.asking()

    writers.set('/component/1 2', { self: true })
    later.asker.check()

    expect([own.saver.conflict.mock.calls.length, asked, later.asker.asking(), later.saver.resolved.mock.calls.length]).toEqual([0, true, false, 1])
  })

  test('sends its answer to the site\'s server, keeping theirs or loading the new version', () => {
    const keeping = window()
    const loading = window()
    keeping.replace({})
    loading.replace({})

    keeping.answer('keepMine')
    loading.answer('loadNew')

    expect([keeping.send.mock.calls, loading.send.mock.calls, keeping.asker.asking(), loading.asker.asking()]).toEqual([[['/component/1 2', true]], [['/component/1 2', false]], false, false])
  })

  test('a change its own person made is answered with the new version for it, unasked', () => {
    const own = window(new Map([['/component/1 2', { self: true }]]))
    own.replace({})
    own.replace({ answered: [] })

    expect([own.send.mock.calls, own.saver.conflict.mock.calls.length]).toEqual([[['/component/1 2', false]], 0])
  })

  test('is not asked again about a change it answered, and is asked again about a newer one', () => {
    const { saver, replace, answer } = window()
    replace({})
    answer('loadNew')

    replace({ htmls: [{ html: '<p>Mine, later</p>', asked: [1] }] })
    replace({ id: '/component/1 3' })

    expect(saver.conflict.mock.calls.length).toBe(2)
  })

  test('is asked again, about the newer version, when another change from outside comes before it answers', () => {
    const { saver, replace } = window()
    replace({})

    replace({ id: '/component/1 3', theirs: 'Newer' })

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
    replace({ id: '/component/1 3' })

    expect([saver.resolved.mock.calls.length, saver.conflict.mock.calls.length]).toEqual([1, 1])
  })
})

describe('a window on a text that waits on someone\'s answer', () => {
  test('is told to wait while another window is asked, and while the server applies a change from outside, also when it was never asked; and not once that is kept or gone', () => {
    const { doc, states, heard, replace, waits } = window()
    const others = { asked: [doc.clientID + 1] }
    heard(() => setMine(states, { applying: true }))
    heard(() => setMine(states, { applying: false }))
    replace(others)
    replace({ ...others, kept: true })
    replace(others)
    replace(undefined)

    expect(waits).toEqual([true, false, true, false, true, false])
  })

  test('that is asked is not told to wait while its question is open, and after keeping theirs waits until the server shows it kept', () => {
    const { replace, answer, waits, waiting } = window()
    replace({})
    const asked = waiting()
    answer('keepMine')
    const afterAnswer = waiting()
    replace({ kept: true })

    expect([asked, afterAnswer, waiting(), waits]).toEqual([false, true, false, [true, false]])
  })

  test('that loaded the new version waits until the server closes the question', () => {
    const { replace, answer, waiting } = window()
    replace({})
    answer('loadNew')
    const answered = waiting()
    replace(undefined)

    expect([answered, waiting()]).toEqual([true, false])
  })

  test('stops waiting when the text closes', () => {
    const { doc, replace, asker, waiting } = window()
    replace({ asked: [doc.clientID + 1] })
    asker.stop()

    expect(waiting()).toBe(false)
  })
})

describe('a window hearing the server\'s view of its text', () => {
  test('is asked only when the view names it, never about the text from before, and is asked again for a new change', () => {
    const { doc, records, states, heard, saver } = window()
    heard(() => outsideOf(records).set('replaced', { id: '/component/1 2', html: '<p>Mine</p>', theirs: 'Theirs', asked: [doc.clientID + 1] }))
    const unnamed = saver.conflict.mock.calls.length
    heard(() => outsideOf(records).set('replaced', { id: '/component/1 2', html: '<p>Mine</p>', theirs: 'Theirs', asked: [doc.clientID + 1, doc.clientID] }))
    heard(() => outsideOf(records).set('replaced', { id: '/component/1 3', html: '<p>Mine</p>', theirs: 'Newer', asked: [doc.clientID] }))

    expect([unnamed, saver.conflict.mock.calls.map(([options]) => options.value), JSON.stringify(viewOf(records, states, '/live')).includes('Mine')]).toEqual([0, ['Theirs', 'Newer'], false])
  })
})

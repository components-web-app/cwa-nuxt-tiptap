import { describe, expect, test } from 'vitest'
import { createOwnSaves } from './own-saves'

const words = (html: string | null) => (html ?? '').replace(/<[^>]+>/g, '')
const doc = (id: number) => Uint8Array.of(id)
const saved = (...html: string[]) => {
  const saves = createOwnSaves(words)
  html.forEach((value, index) => saves.add(value, doc(index)))
  return saves
}

describe('knowing this window\'s own saves', () => {
  test('an answer is matched to the save it holds, not to a newer one', () => {
    const saves = saved('<p>A</p>', '<p>AB</p>')
    saves.answered('v1', '<p>A</p>')
    expect([saves.hasVersion('v1'), saves.docOf('v1')]).toEqual([true, doc(0)])
  })

  test('an answer in the API\'s own form is matched by its words, and is known when it comes back', () => {
    const saves = saved('<p>A</p>', '<p>AB</p>')
    saves.answered('v1', '<div>A</div>')
    expect([saves.docOf('v1'), saves.has('<div>A</div>')]).toEqual([doc(0), true])

    saves.answered('v2', '<div>A</div>')
    expect([saves.hasVersion('v2'), saves.docOf('v2')]).toEqual([true, undefined])
  })

  test('the exact text wins over a newer save with the same words', () => {
    const saves = saved('<p>A</p>', '<b>A</b>')
    saves.answered('v1', '<p>A</p>')
    expect(saves.docOf('v1')).toEqual(doc(0))
  })

  test('a save already answered, or older than one that was, is not matched by its words again', () => {
    const saves = saved('<p>A</p>', '<p>AB</p>')
    saves.answered('v1', '<p>AB</p>')
    saves.answered('v2', '<i>A</i>')
    saves.answered('v3', '<i>AB</i>')
    expect([saves.hasVersion('v2'), saves.hasVersion('v3')]).toEqual([false, false])
  })

  test('a version keeps its first match', () => {
    const saves = saved('<p>A</p>', '<p>AB</p>')
    saves.answered('v1', '<p>A</p>')
    saves.answered('v1', '<p>AB</p>')
    expect(saves.docOf('v1')).toEqual(doc(0))
  })

  test('other words are nobody\'s save here', () => {
    const saves = saved('<p>A</p>')
    saves.answered('v1', '<p>Theirs</p>')
    expect([saves.hasVersion('v1'), saves.has('<p>Theirs</p>')]).toEqual([false, false])
  })

  test('an answer that comes many saves later is still known, though only the newest twenty saves keep their document', () => {
    const typed = Array.from({ length: 500 }, (_, index) => `<p>${index}</p>`)
    const known = (html: string) => {
      const saves = saved(...typed)
      saves.answered('v1', html)
      return [saves.hasVersion('v1'), !!saves.docOf('v1')]
    }
    expect([known('<p>0</p>'), known('<i>0</i>'), known('<p>479</p>'), known('<p>480</p>')]).toEqual([[true, false], [true, false], [true, false], [true, true]])
  })

  test('the oldest of more than five hundred saves is forgotten', () => {
    const saves = saved(...Array.from({ length: 501 }, (_, index) => `${index}`))
    expect([saves.has('0'), saves.has('1')]).toEqual([false, true])
  })
})

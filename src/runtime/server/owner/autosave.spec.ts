import { describe, expect, test } from 'vitest'
import type { Holder } from '../saving/proxy'
import { createAutosave, DEBOUNCE_MS, MAX_DEBOUNCE_MS, RETRY_MS } from './autosave'

function world() {
  let now = 0
  let timers: { at: number, run: () => void }[] = []
  const saves: { at: number, holder?: Holder }[] = []
  let dirty = true
  const clock = {
    now: () => now,
    after(ms: number, run: () => void) {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => {
        timers = timers.filter(one => one !== timer)
      }
    },
  }
  const autosave = createAutosave({ clock, dirty: () => dirty, save: (holder) => {
    saves.push({ at: now, holder })
  } })
  const advance = (ms: number) => {
    const until = now + ms
    for (let next = timers.sort((a, b) => a.at - b.at)[0]; next && next.at <= until; next = timers.sort((a, b) => a.at - b.at)[0]) {
      timers = timers.filter(one => one !== next)
      now = next.at
      next.run()
    }
    now = until
  }
  return { autosave, saves, advance, clean: () => (dirty = false), pending: () => timers.length }
}

describe('when a text saves', () => {
  test('half a second after the last change', () => {
    const { autosave, saves, advance } = world()
    autosave.changed()
    advance(300)
    autosave.changed()
    advance(DEBOUNCE_MS)

    expect(saves.map(({ at }) => at)).toEqual([800])
  })

  test('at most two seconds after the first unsaved change, though typing never pauses', () => {
    const { autosave, saves, advance } = world()
    for (let typed = 0; typed < 12; typed++) {
      autosave.changed()
      advance(250)
    }

    expect(saves.map(({ at }) => at)).toEqual([MAX_DEBOUNCE_MS])
  })

  test('the next save\'s two seconds count from the first change after the last save', () => {
    const { autosave, saves, advance } = world()
    autosave.changed()
    advance(DEBOUNCE_MS)
    advance(1000)
    for (let typed = 0; typed < 12; typed++) {
      autosave.changed()
      advance(250)
    }

    expect(saves.map(({ at }) => at)).toEqual([DEBOUNCE_MS, DEBOUNCE_MS + 1000 + MAX_DEBOUNCE_MS])
  })

  test('never while held by an op, and once more as soon as the hold ends', () => {
    const { autosave, saves, advance } = world()
    autosave.changed()
    autosave.hold(true)
    advance(5000)
    autosave.changed()
    advance(5000)
    const held = saves.length
    autosave.hold(false)
    advance(DEBOUNCE_MS)

    expect([held, saves.length]).toEqual([0, 1])
  })

  test('not at all when nothing is unsaved', () => {
    const { autosave, saves, advance, clean, pending } = world()
    clean()
    autosave.changed()
    advance(5000)

    expect([saves.length, pending()]).toEqual([0, 0])
  })

  test('again two seconds after a save asks to be tried later, as the same person', () => {
    const { autosave, saves, advance } = world()
    autosave.later({ server: 'a', conn: 'c1' })
    advance(RETRY_MS - 1)
    const early = saves.length
    advance(1)

    expect([early, saves]).toEqual([0, [{ at: RETRY_MS, holder: { server: 'a', conn: 'c1' } }]])
  })

  test('a retry that came due during an op\'s hold is made when the hold ends, with nothing typed since', () => {
    const { autosave, saves, advance } = world()
    autosave.later({ server: 'a', conn: 'c1' })
    autosave.hold(true)
    advance(RETRY_MS)
    autosave.hold(false)
    advance(DEBOUNCE_MS)

    expect(saves).toEqual([{ at: RETRY_MS + DEBOUNCE_MS, holder: { server: 'a', conn: 'c1' } }])
  })

  test('a retry waits for an op\'s hold, and a change since leaves only one save', () => {
    const { autosave, saves, advance } = world()
    autosave.later({ server: 'a', conn: 'c1' })
    autosave.hold(true)
    advance(RETRY_MS)
    autosave.changed()
    autosave.hold(false)
    advance(MAX_DEBOUNCE_MS)

    expect(saves.length).toBe(1)
  })

  test('an op\'s hold ending with nothing unsaved leaves nothing to run', () => {
    const { autosave, pending } = world()
    autosave.hold(true)
    autosave.hold(false)

    expect(pending()).toBe(0)
  })

  test('a retry also saves the typing waiting for its half second, and that typing isn\'t saved twice', () => {
    const { autosave, saves, advance } = world()
    autosave.later({ server: 'a', conn: 'c1' })
    advance(RETRY_MS - 300)
    autosave.changed()
    advance(DEBOUNCE_MS)

    expect(saves.map(({ at }) => at)).toEqual([RETRY_MS])
  })

  test('nothing more once stopped', () => {
    const { autosave, saves, advance, pending } = world()
    autosave.changed()
    autosave.later({ server: 'a', conn: 'c1' })
    autosave.stop()
    const left = pending()
    autosave.changed()
    advance(5000)

    expect([left, saves.length]).toEqual([0, 0])
  })
})

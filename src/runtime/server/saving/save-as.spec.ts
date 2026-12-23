import { describe, expect, test } from 'vitest'
import { actAs, NobodyToSaveAs, saveAs } from './save-as'

const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } })
const person = (key: string, cookie = `cookie-${key}`) => ({ key, cookie })

function setUp({ confirmed = {}, answers = {} }: { confirmed?: Record<string, boolean>, answers?: Record<string, number> } = {}) {
  const used: string[] = []
  const sentAway: string[] = []
  const reported: string[] = []
  const deps = {
    confirm: async ({ key }: { key: string }) => confirmed[key] ?? true,
    sendAway: (key: string) => sentAway.push(key),
    report: async <T>({ key }: { key: string }, save: () => Promise<T>) => {
      reported.push(key)
      return save()
    },
  }
  const act = async (cookie: string) => {
    used.push(cookie)
    const key = cookie.replace('cookie-', '')
    if (answers[key]) {
      throw refused(answers[key])
    }
    return cookie
  }
  return { deps, act, used, sentAway, reported }
}

describe('whose cookie a save goes out with', () => {
  test('the last to type since the last save, while still connected', async () => {
    const { deps, act, used, reported } = setUp()

    expect(await saveAs(['b', 'a'], [person('a'), person('b')], undefined, deps, act)).toBe('cookie-b')
    expect([used, reported]).toEqual([['cookie-b'], ['b']])
  })

  test('the one leaving with typing unsaved, whose cookie is still in hand, before anyone who stays', async () => {
    const { deps, act, used } = setUp()

    expect(await saveAs(['b', 'a'], [person('b')], person('a'), deps, act)).toBe('cookie-a')
    expect(used).toEqual(['cookie-a'])
  })

  test('never somebody connected who did not type since the last save, even when they asked for the save', async () => {
    const { deps, act, used, reported } = setUp()

    await expect(saveAs([], [person('a')], person('a'), deps, act)).rejects.toBeInstanceOf(NobodyToSaveAs)
    await expect(saveAs(['gone'], [person('a')], person('a'), deps, act)).rejects.toBeInstanceOf(NobodyToSaveAs)
    expect([used, reported]).toEqual([[], []])
  })

  test('never somebody who typed and has gone, their cookie let go', async () => {
    const { deps, act, used } = setUp()

    await expect(saveAs(['a'], [] as ReturnType<typeof person>[], person('a', ''), deps, act)).rejects.toBeInstanceOf(NobodyToSaveAs)
    expect(used).toEqual([])
  })

  test('somebody not confirmed is passed over for the next who typed', async () => {
    const { deps, act, used } = setUp({ confirmed: { a: false } })

    expect(await saveAs(['a', 'b'], [person('a'), person('b'), person('c')], undefined, deps, act)).toBe('cookie-b')
    expect(used).toEqual(['cookie-b'])
  })

  test('somebody the API refuses at save time is sent away, and the save fails, never tried as another', async () => {
    const { deps, act, used, sentAway, reported } = setUp({ answers: { a: 401 } })

    await expect(saveAs(['a', 'b'], [person('a'), person('b')], undefined, deps, act)).rejects.toThrow('401')
    expect([used, sentAway, reported]).toEqual([['cookie-a'], ['a'], ['a']])
  })

  test('another failure is the save\'s own, and sends nobody away', async () => {
    const { deps, act, used, sentAway } = setUp({ answers: { a: 503 } })

    await expect(saveAs(['a', 'b'], [person('a'), person('b')], undefined, deps, act)).rejects.toThrow('503')
    expect([used, sentAway]).toEqual([['cookie-a'], []])
  })
})

describe('acting for the window that asked', () => {
  test('goes out with that person\'s cookie only', async () => {
    const { deps, act, used } = setUp()

    expect(await actAs(person('a'), deps, act)).toBe('cookie-a')
    expect(used).toEqual(['cookie-a'])
  })

  test('does nothing for somebody not confirmed, and sends away somebody the API refuses', async () => {
    const { deps, act, used, sentAway } = setUp({ confirmed: { a: false }, answers: { b: 403 } })

    expect(await actAs(person('a'), deps, act)).toBeUndefined()
    await expect(actAs(person('b'), deps, act)).rejects.toThrow('403')
    expect([used, sentAway]).toEqual([['cookie-b'], ['b']])
  })
})

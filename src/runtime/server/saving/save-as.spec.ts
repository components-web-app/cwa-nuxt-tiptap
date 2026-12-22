import { describe, expect, test } from 'vitest'
import { NobodyToSaveAs, saveAs } from './save-as'

const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } })
const person = (key: string) => ({ key, cookie: `cookie-${key}` })

function setUp({ confirmed = {}, asked = {}, answers = {} }: { confirmed?: Record<string, boolean>, asked?: Record<string, boolean | undefined>, answers?: Record<string, number> } = {}) {
  const used: string[] = []
  const checked: string[] = []
  const sentAway: string[] = []
  const reported: string[] = []
  const deps = {
    confirm: async ({ key }: { key: string }) => {
      checked.push(`confirm ${key}`)
      return confirmed[key] ?? true
    },
    ask: async ({ key }: { key: string }) => {
      checked.push(`ask ${key}`)
      return key in asked ? asked[key] : true
    },
    sendAway: (key: string) => sentAway.push(key),
    report: async <T>(save: () => Promise<T>) => {
      reported.push('saving')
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
  return { deps, act, used, checked, sentAway, reported }
}

describe('whose cookie a save goes out with', () => {
  test('the last to change the text, while still connected', async () => {
    const { deps, act, used } = setUp()

    expect(await saveAs([person('a'), person('b')], person('b'), deps, act)).toBe('cookie-b')
    expect(used).toEqual(['cookie-b'])
  })

  test('a change the server made itself, with no cookie, goes out as somebody connected and never with no cookie', async () => {
    const { deps, act, used } = setUp()

    expect(await saveAs([person('a')], {}, deps, act)).toBe('cookie-a')
    expect(used).toEqual(['cookie-a'])
  })

  test('somebody still connected comes before the one who typed and has gone', async () => {
    const { deps, act, used, checked } = setUp()

    await saveAs([person('a')], person('gone'), deps, act)

    expect([used, checked]).toEqual([['cookie-a'], ['confirm a']])
  })

  test('the one who typed and has gone is used only when nobody is connected, after a fresh check', async () => {
    const { deps, act, used, checked } = setUp()

    expect(await saveAs([], person('gone'), deps, act)).toBe('cookie-gone')
    expect([used, checked]).toEqual([['cookie-gone'], ['ask gone']])
  })

  test('with nobody connected and the one who has gone refused, nobody is saved as and nothing is reported', async () => {
    const { deps, act, used, reported } = setUp({ asked: { gone: false } })

    await expect(saveAs([], person('gone'), deps, act)).rejects.toBeInstanceOf(NobodyToSaveAs)
    expect([used, reported]).toEqual([[], []])
  })

  test('with nobody at all, nobody is saved as and nothing is reported', async () => {
    const { deps, act, reported } = setUp()

    await expect(saveAs([], {}, deps, act)).rejects.toBeInstanceOf(NobodyToSaveAs)
    expect(reported).toEqual([])
  })

  test('when the API cannot answer for the one who has gone, the save fails to be tried again, not as nobody', async () => {
    const { deps, act, used } = setUp({ asked: { gone: undefined } })

    const error = await saveAs([], person('gone'), deps, act).catch(error => error)

    expect([error instanceof NobodyToSaveAs, error instanceof Error, used]).toEqual([false, true, []])
  })

  test('somebody not confirmed is passed over for the next', async () => {
    const { deps, act, used } = setUp({ confirmed: { a: false } })

    expect(await saveAs([person('a'), person('b')], person('a'), deps, act)).toBe('cookie-b')
    expect(used).toEqual(['cookie-b'])
  })

  test('somebody the API refuses at save time is sent away, and the save goes out as the next', async () => {
    const { deps, act, used, sentAway, reported } = setUp({ answers: { a: 401 } })

    expect(await saveAs([person('a'), person('b')], person('a'), deps, act)).toBe('cookie-b')
    expect([used, sentAway, reported]).toEqual([['cookie-a', 'cookie-b'], ['a'], ['saving']])
  })

  test('another failure is the save\'s own, and is not tried as somebody else', async () => {
    const { deps, act, used } = setUp({ answers: { a: 503 } })

    await expect(saveAs([person('a'), person('b')], person('a'), deps, act)).rejects.toThrow('503')
    expect(used).toEqual(['cookie-a'])
  })

  test('each person is tried once, even when connected twice', async () => {
    const { deps, act, used } = setUp({ answers: { a: 401 } })

    await expect(saveAs([person('a'), person('a')], person('a'), deps, act)).rejects.toThrow('401')
    expect(used).toEqual(['cookie-a'])
  })
})

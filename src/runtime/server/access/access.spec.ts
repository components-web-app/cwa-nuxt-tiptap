import { describe, expect, test, vi } from 'vitest'
import { createAccess, personKey, RECHECK_MS } from './access'

const answer = (status: number) => Object.assign(new Error(String(status)), { response: { status } })
const who = (key: string) => ({ key })

function setUp(answers: Record<string, number>, { failing = 0 } = {}) {
  let now = 0
  const asked: string[] = []
  const sentAway: string[] = []
  const closed: string[] = []
  const failed: unknown[] = []
  const tries: string[] = []
  const takeOut = async (key: string, into: string[]) => {
    tries.push(key)
    if (failing-- > 0) {
      throw new Error('down')
    }
    into.push(key)
  }
  const access = createAccess<{ key: string }>({
    check: async ({ key }) => {
      asked.push(key)
      if (answers[key]) {
        throw answer(answers[key])
      }
    },
    refuse: key => takeOut(key, sentAway),
    unconfirmed: key => takeOut(key, closed),
    failed: error => void failed.push((error as Error).message),
    now: () => now,
  })
  return { access, asked, sentAway, closed, failed, tries, later: (ms: number) => now += ms, answers }
}

describe('access to a shared text, checked again while connected', () => {
  test('is checked again every fifteen seconds', () => {
    expect(RECHECK_MS).toBe(15_000)
  })

  test('a person let in is not asked about again within the period', async () => {
    const { access, asked, later } = setUp({})
    access.letIn(who('user=admin'))
    later(RECHECK_MS - 1)

    expect([await access.confirm(who('user=admin')), asked]).toEqual([true, []])
  })

  test.each([
    ['signed out elsewhere', 401],
    ['no longer an admin', 403],
    ['whose session has ended', 401],
  ])('a person %s is asked about again after the period, refused, and sent away', async (_, status) => {
    const { access, asked, sentAway, later } = setUp({ 'user=other': status })
    access.letIn(who('user=other'))
    later(RECHECK_MS)

    expect([await access.confirm(who('user=other')), asked, sentAway]).toEqual([false, ['user=other'], ['user=other']])
  })

  test('once refused, a person stays refused without asking the API again', async () => {
    const { access, asked, later } = setUp({ 'user=other': 403 })
    access.letIn(who('user=other'))
    later(RECHECK_MS)
    await access.confirm(who('user=other'))

    expect([await access.confirm(who('user=other')), asked]).toEqual([false, ['user=other']])
  })

  test('an API that cannot answer once sends nobody away, and is asked again when the next check is due', async () => {
    const { access, asked, sentAway, later, answers } = setUp({ 'user=admin': 503 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)

    const during = await access.confirm(who('user=admin'))
    const soon = await access.confirm(who('user=admin'))
    delete answers['user=admin']
    later(RECHECK_MS)
    const after = await access.confirm(who('user=admin'))

    expect([during, soon, after, asked, sentAway]).toEqual([true, true, true, ['user=admin', 'user=admin'], []])
  })

  test('a person the API could not confirm for two periods in a row is closed, never refused, and let through again only once a join lets them in', async () => {
    const { access, sentAway, closed, later, answers } = setUp({ 'user=admin': 503 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    const first = await access.confirm(who('user=admin'))
    later(RECHECK_MS)
    const second = await access.confirm(who('user=admin'))
    delete answers['user=admin']
    const third = await access.confirm(who('user=admin'))
    access.letIn(who('user=admin'))

    expect([first, second, third, await access.confirm(who('user=admin')), sentAway, closed]).toEqual([true, false, false, true, [], ['user=admin']])
  })

  test('a person closed as the API could not confirm them stays closed for every message while the API is still down, and is forgotten with nothing kept', async () => {
    const { access, closed, later } = setUp({ 'user=admin': 503 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    const messages = await Promise.all([0, 1].map(() => access.extension.beforeHandleMessage!({ context: who('user=admin') } as never).catch((error: { reason?: string }) => error.reason)))
    access.forget('user=admin')

    expect([messages, closed, access.size()]).toEqual([['cwa:closed', 'cwa:closed'], ['user=admin'], 0])
  })

  test('a person whose take-out fails once they could not be confirmed is still closed, the failure logged, and it is tried again at the next round until it is done', async () => {
    const { access, closed, failed, tries, later } = setUp({ 'user=admin': 503 }, { failing: 2 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    later(RECHECK_MS)
    const confirmed = await access.confirm(who('user=admin'))
    await access.recheck([who('user=admin')])
    const failing = [...closed]
    await access.recheck([who('user=admin')])
    await access.recheck([who('user=admin')])
    access.forget('user=admin')

    expect([confirmed, failing, closed, failed, tries.length, access.size()]).toEqual([false, [], ['user=admin'], ['down', 'down'], 3, 0])
  })

  test('a person let back in after a take-out that failed owes none, and nothing is kept of it', async () => {
    const { access, tries, later } = setUp({ 'user=admin': 503 }, { failing: 1 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    access.letIn(who('user=admin'))
    const kept = access.size()
    access.forget('user=admin')
    access.letIn(who('user=admin'))

    expect([kept, access.size(), tries.length]).toEqual([1, 1, 1])
  })

  test('a take-out still owed runs when asked for, once, and none runs for someone who owes none', async () => {
    const { access, closed, tries, later } = setUp({ 'user=admin': 503 }, { failing: 1 })
    access.letIn(who('user=admin'))
    access.letIn(who('user=other'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    await access.owed('user=admin')
    await access.owed('user=admin')
    await access.owed('user=other')

    expect([closed, tries]).toEqual([['user=admin'], ['user=admin', 'user=admin']])
  })

  test('a refused person whose take-out fails has it tried again at the next round, and the failure logged', async () => {
    const { access, sentAway, failed, tries, later } = setUp({ 'user=other': 403 }, { failing: 1 })
    access.letIn(who('user=other'))
    later(RECHECK_MS)
    await access.recheck([who('user=other')])
    const failing = [...sentAway]
    await access.recheck([who('user=other')])
    await access.recheck([who('user=other')])

    expect([failing, sentAway, failed, tries.length]).toEqual([[], ['user=other'], ['down'], 2])
  })

  test('a message from a person whose take-out failed has it tried again before its connection is closed', async () => {
    const { access, closed, later } = setUp({ 'user=admin': 503 }, { failing: 1 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    const before = [...closed]

    await expect(access.extension.beforeHandleMessage!({ context: who('user=admin') } as never)).rejects.toMatchObject({ reason: 'cwa:closed' })
    expect([before, closed]).toEqual([[], ['user=admin']])
  })

  test('an answer between two failures starts the two periods again', async () => {
    const { access, sentAway, later, answers } = setUp({})
    access.letIn(who('user=admin'))
    answers['user=admin'] = 503
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    delete answers['user=admin']
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    answers['user=admin'] = 503
    later(RECHECK_MS)

    expect([await access.confirm(who('user=admin')), sentAway]).toEqual([true, []])
  })

  test('a person not known, such as one forgotten while connecting again, is asked about before their message is let through', async () => {
    const { access, asked } = setUp({ 'user=other': 403 })

    expect([await access.confirm(who('user=other')), asked]).toEqual([false, ['user=other']])
  })

  test('many messages at once while a check is due ask the API only once', async () => {
    const { access, asked, later } = setUp({})
    access.letIn(who('user=admin'))
    later(RECHECK_MS)

    await Promise.all([access.confirm(who('user=admin')), access.confirm(who('user=admin')), access.confirm(who('user=admin'))])
    expect(asked).toEqual(['user=admin'])
  })

  test('the regular round asks about everyone whose check is due, and sends away those refused', async () => {
    const { access, asked, sentAway, later } = setUp({ 'user=other': 403 })
    access.letIn(who('user=admin'))
    access.letIn(who('user=other'))
    later(RECHECK_MS)

    await access.recheck([who('user=admin'), who('user=other'), who('user=admin')])
    expect([asked.sort(), sentAway]).toEqual([['user=admin', 'user=other'], ['user=other']])
  })

  test('the regular round asks about nobody whose check is not yet due', async () => {
    const { access, asked } = setUp({})
    access.letIn(who('user=admin'))
    access.letIn(who('user=other'))

    await access.recheck([who('user=admin'), who('user=other')])
    expect(asked).toEqual([])
  })

  test('a message from a refused person is stopped before it reaches the text, closing that connection', async () => {
    const { access, later } = setUp({ 'user=other': 403 })
    access.letIn(who('user=other'))
    later(RECHECK_MS)
    const close = vi.fn()

    await expect(access.extension.beforeHandleMessage!({ context: who('user=other'), connection: { close } } as never)).rejects.toMatchObject({ code: 4403, reason: 'Forbidden' })
  })

  test('a message from a person the API could not confirm for two periods closes that connection to join again, not as refused', async () => {
    const { access, later } = setUp({ 'user=admin': 503 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    await access.confirm(who('user=admin'))
    later(RECHECK_MS)

    await expect(access.extension.beforeHandleMessage!({ context: who('user=admin') } as never)).rejects.toMatchObject({ code: 4403, reason: 'cwa:closed' })
  })

  test('a message from a person still let in reaches the text', async () => {
    const { access } = setUp({})
    access.letIn(who('user=admin'))

    await expect(access.extension.beforeHandleMessage!({ context: who('user=admin') } as never)).resolves.toBeUndefined()
  })

  test('nothing is kept of the people who came and went', async () => {
    const { access, answers } = setUp({})
    for (let index = 0; index < 100; index++) {
      const person = who(`user=${index}`)
      answers[person.key] = index % 2 ? 403 : 0
      access.letIn(person)
      await access.confirm(person, true)
      access.forget(person.key)
    }

    expect(access.size()).toBe(0)
  })

  test('a person forgotten is asked about again when they next send something', async () => {
    const { access, asked } = setUp({})
    access.letIn(who('user=admin'))
    access.forget('user=admin')

    await access.confirm(who('user=admin'))
    expect(asked).toEqual(['user=admin'])
  })
})

describe('the key a person is known by', () => {
  test('is a hash of the site and the cookie, never the cookie, the same for the same pair and another for any other', () => {
    const keys = [personKey('site.test', 'session=a'), personKey('site.test', 'session=a'), personKey('site.test', 'session=b'), personKey('other.test', 'session=a')]

    expect([keys.some(key => key.includes('session') || key.includes('site.test')), keys[0] === keys[1], new Set(keys).size, keys[0]]).toEqual([false, true, 3, expect.stringMatching(/^[\w-]{43}$/)])
  })
})

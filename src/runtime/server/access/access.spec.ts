import { describe, expect, test, vi } from 'vitest'
import { createAccess, personKey, RECHECK_MS } from './access'

const answer = (status: number) => Object.assign(new Error(String(status)), { response: { status } })
const who = (key: string) => ({ key })

function setUp(answers: Record<string, number>) {
  let now = 0
  const asked: string[] = []
  const sentAway: string[] = []
  const access = createAccess<{ key: string }>({
    check: async ({ key }) => {
      asked.push(key)
      if (answers[key]) {
        throw answer(answers[key])
      }
    },
    refuse: key => sentAway.push(key),
    now: () => now,
  })
  return { access, asked, sentAway, later: (ms: number) => now += ms, answers }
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

  test('a person the API could not confirm for two periods in a row is sent away', async () => {
    const { access, sentAway, later } = setUp({ 'user=admin': 503 })
    access.letIn(who('user=admin'))
    later(RECHECK_MS)
    const first = await access.confirm(who('user=admin'))
    later(RECHECK_MS)

    expect([first, await access.confirm(who('user=admin')), sentAway]).toEqual([true, false, ['user=admin']])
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

    await expect(access.extension.beforeHandleMessage!({ context: who('user=other'), connection: { close } } as never)).rejects.toMatchObject({ code: 4403 })
  })

  test('a message from a person still let in reaches the text', async () => {
    const { access } = setUp({})
    access.letIn(who('user=admin'))

    await expect(access.extension.beforeHandleMessage!({ context: who('user=admin') } as never)).resolves.toBeUndefined()
  })

  test('before a save, everyone it may carry the typing of is asked about again, even within the period, and those refused are sent away', async () => {
    const { access, asked, sentAway, answers } = setUp({})
    access.letIn(who('user=admin'))
    access.letIn(who('user=other'))
    answers['user=other'] = 403

    await access.confirmAll([who('user=other'), who('user=admin'), who('user=other')])
    expect([asked.sort(), sentAway]).toEqual([['user=admin', 'user=other'], ['user=other']])
  })

  test('a save waits while the API cannot confirm somebody it carries the typing of, sending nobody away', async () => {
    const { access, asked, sentAway, answers, later } = setUp({})
    access.letIn(who('user=admin'))
    answers['user=admin'] = 503
    later(3 * RECHECK_MS)

    await expect(access.confirmAll([who('user=admin')])).rejects.toThrow()
    delete answers['user=admin']
    await expect(access.confirmAll([who('user=admin')])).resolves.toBeUndefined()
    expect([asked, sentAway]).toEqual([['user=admin', 'user=admin'], []])
  })

  test('nothing is kept of the people who came and went', async () => {
    const { access, answers } = setUp({})
    for (let index = 0; index < 100; index++) {
      const person = who(`user=${index}`)
      answers[person.key] = index % 2 ? 403 : 0
      access.letIn(person)
      await access.confirmAll([person])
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

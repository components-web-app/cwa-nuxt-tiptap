import { describe, expect, test, vi } from 'vitest'
import { createAccess, RECHECK_MS } from './access'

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

  test('asking afresh about somebody who has gone answers yes, no once refused, or nothing while the API cannot answer', async () => {
    const { access, asked, later } = setUp({ 'user=out': 401, 'user=down': 503 })
    access.letIn(who('user=fine'))
    later(1)

    expect([await access.ask(who('user=fine')), await access.ask(who('user=out')), await access.ask(who('user=down')), await access.ask(who('user=out')), asked]).toEqual([true, false, undefined, false, ['user=fine', 'user=out', 'user=down']])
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

  test('before a save, everyone who changed the text since the last save is asked about again, even within the period', async () => {
    const { access, asked, sentAway, answers } = setUp({})
    access.letIn(who('user=admin'))
    access.letIn(who('user=other'))
    access.changedBy('doc', who('user=other'))
    access.changedBy('doc', who('user=admin'))
    access.changedBy('doc', who('user=other'))
    answers['user=other'] = 403

    await access.confirmChanges('doc')
    expect([asked.sort(), sentAway]).toEqual([['user=admin', 'user=other'], ['user=other']])
  })

  test('only those who changed it since the last save are asked about, and only the text they changed', async () => {
    const { access, asked } = setUp({})
    access.letIn(who('user=admin'))
    access.letIn(who('user=other'))
    access.changedBy('doc', who('user=admin'))
    access.changedBy('another', who('user=other'))
    await access.confirmChanges('doc')

    await access.confirmChanges('doc')
    expect(asked).toEqual(['user=admin'])
  })

  test('a save waits while the API cannot confirm somebody who changed the text, sending nobody away, and asks again on the next try', async () => {
    const { access, asked, sentAway, answers, later } = setUp({})
    access.letIn(who('user=admin'))
    access.changedBy('doc', who('user=admin'))
    answers['user=admin'] = 503
    later(3 * RECHECK_MS)

    await expect(access.confirmChanges('doc')).rejects.toThrow()
    delete answers['user=admin']
    await expect(access.confirmChanges('doc')).resolves.toBeUndefined()
    expect([asked, sentAway]).toEqual([['user=admin', 'user=admin'], []])
  })

  test('nothing is kept of the people who came and went, or of the texts closed', async () => {
    const { access, answers } = setUp({})
    for (let index = 0; index < 100; index++) {
      const person = who(`user=${index}`)
      answers[person.key] = index % 2 ? 403 : 0
      access.letIn(person)
      access.changedBy(`doc${index}`, person)
      await access.confirmChanges(`doc${index}`)
      access.changedBy(`doc${index}`, person)
      await access.confirm(person, true)
      access.forget(person.key)
      access.forgetText(`doc${index}`)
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

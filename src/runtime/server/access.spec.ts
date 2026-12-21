import { describe, expect, test, vi } from 'vitest'
import { createAccess, RECHECK_MS } from './access'

const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } })

function setUp(answers: Record<string, number>) {
  let now = 0
  const asked: string[] = []
  const sentAway: string[] = []
  const access = createAccess({
    check: async (cookie) => {
      asked.push(cookie)
      if (answers[cookie]) {
        throw refused(answers[cookie])
      }
    },
    refuse: cookie => sentAway.push(cookie),
    now: () => now,
  })
  return { access, asked, sentAway, later: (ms: number) => now += ms, answers }
}

describe('access to a shared text, checked again while connected', () => {
  test('a person let in is not asked about again within a minute', async () => {
    const { access, asked, later } = setUp({})
    access.letIn('user=admin')
    later(RECHECK_MS - 1)

    expect([await access.confirm('user=admin'), asked]).toEqual([true, []])
  })

  test.each([
    ['signed out elsewhere', 401],
    ['no longer an admin', 403],
    ['whose session has ended', 401],
  ])('a person %s is asked about again after a minute, refused, and sent away', async (_, status) => {
    const { access, asked, sentAway, later } = setUp({ 'user=other': status })
    access.letIn('user=other')
    later(RECHECK_MS)

    expect([await access.confirm('user=other'), asked, sentAway]).toEqual([false, ['user=other'], ['user=other']])
  })

  test('once refused, a person stays refused without asking the API again', async () => {
    const { access, asked, later } = setUp({ 'user=other': 403 })
    access.letIn('user=other')
    later(RECHECK_MS)
    await access.confirm('user=other')

    expect([await access.confirm('user=other'), asked]).toEqual([false, ['user=other']])
  })

  test('an API that cannot answer sends nobody away, and asks again next time', async () => {
    const { access, asked, sentAway, later, answers } = setUp({ 'user=admin': 503 })
    access.letIn('user=admin')
    later(RECHECK_MS)

    const during = await access.confirm('user=admin')
    delete answers['user=admin']
    const after = await access.confirm('user=admin')

    expect([during, after, asked, sentAway]).toEqual([true, true, ['user=admin', 'user=admin'], []])
  })

  test('many messages at once while a check is due ask the API only once', async () => {
    const { access, asked, later } = setUp({})
    access.letIn('user=admin')
    later(RECHECK_MS)

    await Promise.all([access.confirm('user=admin'), access.confirm('user=admin'), access.confirm('user=admin')])
    expect(asked).toEqual(['user=admin'])
  })

  test('the regular round asks about everyone whose check is due, and sends away those refused', async () => {
    const { access, asked, sentAway, later } = setUp({ 'user=other': 403 })
    access.letIn('user=admin')
    access.letIn('user=other')
    later(RECHECK_MS)

    await access.recheck(['user=admin', 'user=other', 'user=admin'])
    expect([asked.sort(), sentAway]).toEqual([['user=admin', 'user=other'], ['user=other']])
  })

  test('the regular round asks about nobody whose check is not yet due', async () => {
    const { access, asked } = setUp({})
    access.letIn('user=admin')
    access.letIn('user=other')

    await access.recheck(['user=admin', 'user=other'])
    expect(asked).toEqual([])
  })

  test('a message from a refused person is stopped before it reaches the text, closing that connection', async () => {
    const { access, later } = setUp({ 'user=other': 403 })
    access.letIn('user=other')
    later(RECHECK_MS)
    const close = vi.fn()

    await expect(access.extension.beforeHandleMessage!({ context: { cookie: 'user=other' }, connection: { close } } as never)).rejects.toMatchObject({ code: 4403 })
  })

  test('a message from a person still let in reaches the text', async () => {
    const { access } = setUp({})
    access.letIn('user=admin')

    await expect(access.extension.beforeHandleMessage!({ context: { cookie: 'user=admin' } } as never)).resolves.toBeUndefined()
  })

  test('before a save, everyone who changed the text since the last save is asked about again, even within the minute', async () => {
    const { access, asked, sentAway, answers } = setUp({})
    access.letIn('user=admin')
    access.letIn('user=other')
    access.changedBy('doc', 'user=other')
    access.changedBy('doc', 'user=admin')
    access.changedBy('doc', 'user=other')
    answers['user=other'] = 403

    await access.confirmChanges('doc')
    expect([asked.sort(), sentAway]).toEqual([['user=admin', 'user=other'], ['user=other']])
  })

  test('only those who changed it since the last save are asked about, and only the text they changed', async () => {
    const { access, asked } = setUp({})
    access.letIn('user=admin')
    access.letIn('user=other')
    access.changedBy('doc', 'user=admin')
    access.changedBy('another', 'user=other')
    await access.confirmChanges('doc')

    await access.confirmChanges('doc')
    expect(asked).toEqual(['user=admin'])
  })
})

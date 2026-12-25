import { afterEach, describe, expect, test, vi } from 'vitest'
import { effectScope } from 'vue'
import { createCwaEventsDouble, CWA_EVENTS, CWA_PRIORITY, CwaActionRefused, CwaActionStopped, HANDLED_TIME_LIMIT, WRAPPER_TIME_LIMIT } from './utils/cwa-events-double'

const PUBLISH = { name: 'publish', iri: '/a', targetIri: '/a' } as const

afterEach(() => {
  vi.useRealTimers()
})

const installed = (file: string) => import(new URL(`../node_modules/@cwa/nuxt/dist/runtime/events/${file}`, import.meta.url).href)

test('the double has the installed module\'s events, modes, priorities and time limits', async () => {
  const [{ CWA_EVENTS: real }, dispatcher] = await Promise.all([installed('event-map.js'), installed('cwa-events.js')])

  expect([CWA_EVENTS, CWA_PRIORITY, HANDLED_TIME_LIMIT, WRAPPER_TIME_LIMIT]).toEqual([real, dispatcher.CWA_PRIORITY, dispatcher.HANDLED_TIME_LIMIT, dispatcher.WRAPPER_TIME_LIMIT])
})

test('a wrapper of the double, as of the module, settles with the action itself once it has called next', async () => {
  const { CwaEvents } = await installed('cwa-events.js')
  const { CWA_EVENTS: real } = await installed('event-map.js')
  const wrapped = async (events: { wrap: (name: 'publish', wrapper: (action: unknown, next: () => Promise<unknown>) => Promise<unknown>) => unknown, run: (action: typeof PUBLISH, perform: () => Promise<string>) => Promise<string> }) => {
    events.wrap('publish', async (_action, next) => {
      await next()
      throw new Error('after the action')
    })
    return events.run(PUBLISH, async () => 'stored')
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})

  expect([await wrapped(createCwaEventsDouble().events), await wrapped(new CwaEvents(real))]).toEqual(['stored', 'stored'])
})

test('a wrapper of the double, as of the module, sees next() reject as refused when the action is refused, while the run still gives its result', async () => {
  const { CwaEvents, CwaActionRefused: realRefused } = await installed('cwa-events.js')
  const { CWA_EVENTS: real } = await installed('event-map.js')
  const refusal = async (events: { wrap: (name: 'publish', wrapper: (action: unknown, next: () => Promise<unknown>) => Promise<unknown>) => unknown, run: (action: typeof PUBLISH, perform: () => Promise<boolean>, options: { refused: (result: boolean) => boolean }) => Promise<boolean> }, refusedClass: new () => Error) => {
    let seen: unknown
    events.wrap('publish', async (_action, next) => {
      seen = await next().catch(error => error instanceof refusedClass ? 'refused' : error)
    })
    return [await events.run(PUBLISH, async () => false, { refused: result => result === false }), seen]
  }

  expect([await refusal(createCwaEventsDouble().events, CwaActionRefused), await refusal(new CwaEvents(real), realRefused)]).toEqual([[false, 'refused'], [false, 'refused']])
})

describe('the double of the module\'s events: listeners', () => {
  test('run highest priority first, and equal priorities in the order they were added', () => {
    const { events } = createCwaEventsDouble()
    const order: string[] = []
    events.on('cwa:auth:signed-out', () => void order.push('default 1'))
    events.on('cwa:auth:signed-out', () => void order.push('inner'), { priority: CWA_PRIORITY.INNERMOST })
    events.on('cwa:auth:signed-out', () => void order.push('outer'), { priority: CWA_PRIORITY.OUTERMOST })
    events.on('cwa:auth:signed-out', () => void order.push('default 2'))

    events.tell('cwa:auth:signed-out', undefined)

    expect(order).toEqual(['outer', 'default 1', 'default 2', 'inner'])
  })

  test('a throwing told listener is recorded and the others still run', () => {
    const { events } = createCwaEventsDouble()
    const after = vi.fn()
    events.on('cwa:auth:signed-out', () => {
      throw new Error('broken')
    })
    events.on('cwa:auth:signed-out', after)

    events.tell('cwa:auth:signed-out', undefined)

    expect([after.mock.calls.length, events.failures.length]).toEqual([1, 1])
  })

  test('a handled event takes the first answer, and a listener that throws or runs out of time counts as none', async () => {
    vi.useFakeTimers()
    const { events } = createCwaEventsDouble()
    const last = vi.fn(() => true as const)
    events.on('cwa:mercure:received', () => {
      throw new Error('broken')
    }, { priority: 2 })
    events.on('cwa:mercure:received', () => new Promise<true>(() => {}), { priority: 1 })
    events.on('cwa:mercure:received', last)
    events.on('cwa:mercure:received', () => {
      throw new Error('never asked')
    }, { priority: -1 })

    const answer = events.ask('cwa:mercure:received', { message: {} })
    await vi.advanceTimersByTimeAsync(2000)

    expect([await answer, last.mock.calls.length]).toEqual([true, 1])
  })
})

describe('the double of the module\'s events: wrappers', () => {
  test('nest by priority, outermost first, with the innermost right around the action, whose own result is returned', async () => {
    const { events } = createCwaEventsDouble()
    const order: string[] = []
    const around = (name: string) => async (_action: unknown, next: () => Promise<unknown>) => {
      order.push(`${name} in`)
      await next()
      order.push(`${name} out`)
      return 'ignored'
    }
    events.wrap('publish', around('inner'), { priority: CWA_PRIORITY.INNERMOST })
    events.wrap('publish', around('outer'), { priority: CWA_PRIORITY.OUTERMOST })
    events.wrap('publish', around('middle'))
    events.wrap('delete', around('other action'))

    const result = await events.run(PUBLISH, async () => {
      order.push('action')
      return 'stored'
    })

    expect([result, order]).toEqual(['stored', ['outer in', 'middle in', 'inner in', 'action', 'inner out', 'middle out', 'outer out']])
  })

  test('a wrapper that never calls next, or throws, stops the action', async () => {
    const { events } = createCwaEventsDouble()
    const action = vi.fn(async () => 'stored')
    const remove = events.wrap('publish', async () => undefined)
    const silent = await events.run(PUBLISH, action).catch(error => error)
    remove()
    events.wrap('publish', async () => {
      throw new Error('locked elsewhere')
    })
    const thrown = await events.run(PUBLISH, action).catch(error => error)

    expect([silent instanceof CwaActionStopped, thrown instanceof CwaActionStopped, thrown.message.includes('locked elsewhere'), action.mock.calls.length]).toEqual([true, true, true, 0])
  })

  test('the 15 s limit counts only until next is called', async () => {
    vi.useFakeTimers()
    const { events } = createCwaEventsDouble()
    const action = vi.fn(() => new Promise<string>(resolve => setTimeout(() => resolve('stored'), 20000)))
    const remove = events.wrap('publish', async (_a, next) => next())
    const slowAction = events.run(PUBLISH, action)
    await vi.advanceTimersByTimeAsync(20000)
    await expect(slowAction).resolves.toBe('stored')
    remove()
    action.mockClear()
    events.wrap('publish', async (_a, next) => {
      await new Promise(resolve => setTimeout(resolve, 16000))
      return next()
    })

    const slowWrapper = events.run(PUBLISH, action)
    const stopped = expect(slowWrapper).rejects.toBeInstanceOf(CwaActionStopped)
    await vi.advanceTimersByTimeAsync(15000)
    await stopped
    await vi.advanceTimersByTimeAsync(1000)

    expect(action).not.toHaveBeenCalled()
  })

  test('the action runs once and a wrapper\'s finally runs once, whether it succeeds or fails, even when next is called twice', async () => {
    const { events } = createCwaEventsDouble()
    const released = vi.fn()
    events.wrap('publish', async (_a, next) => {
      try {
        await next()
        return await next()
      }
      finally {
        released()
      }
    })
    const action = vi.fn(async () => 'stored')

    await events.run(PUBLISH, action)
    const refused = await events.run(PUBLISH, async () => {
      throw new Error('refused')
    }).catch(error => error)

    expect([action.mock.calls.length, released.mock.calls.length, refused.message, refused instanceof CwaActionStopped]).toEqual([1, 2, 'refused', false])
  })

  test('a Cancel at the confirm comes before the chain, so no wrapper runs', async () => {
    const double = createCwaEventsDouble()
    const wrapper = vi.fn((_a, next: () => Promise<unknown>) => next())
    const action = vi.fn(async () => 'stored')
    double.events.wrap('publish', wrapper)

    const cancelled = await double.act(PUBLISH, action, async () => false)
    const confirmed = await double.act(PUBLISH, action, async () => true)

    expect([cancelled, confirmed, wrapper.mock.calls.length, action.mock.calls.length]).toEqual([undefined, 'stored', 1, 1])
  })

  test('an action a wrapper stops is answered as nothing, while any other failure is thrown', async () => {
    const double = createCwaEventsDouble()
    double.events.wrap('publish', async () => undefined)
    const stopped = await double.act(PUBLISH, async () => 'stored')
    double.events.wrap('delete', async (_a, next) => next())
    const failed = await double.act({ name: 'delete', iri: '/a', targetIri: '/a', recoverable: false }, async () => {
      throw new Error('refused')
    }).catch(error => error.message)

    expect([stopped, failed]).toEqual([undefined, 'refused'])
  })
})

describe('the double of the module\'s events: registration', () => {
  test('useCwaEvents removes its listeners and wrappers when the calling scope ends', async () => {
    const double = createCwaEventsDouble()
    const handler = vi.fn()
    const wrapper = vi.fn((_a, next: () => Promise<unknown>) => next())
    const scope = effectScope()
    scope.run(() => {
      double.useCwaEvents().on('cwa:auth:signed-out', handler)
      double.useCwaEvents().wrap('publish', wrapper)
    })
    double.events.tell('cwa:auth:signed-out', undefined)
    await double.events.run(PUBLISH, async () => undefined)

    scope.stop()
    double.events.tell('cwa:auth:signed-out', undefined)
    await double.events.run(PUBLISH, async () => undefined)

    expect([handler.mock.calls.length, wrapper.mock.calls.length, double.events.listens('cwa:auth:signed-out')]).toEqual([1, 1, false])
  })

  test('a plugin\'s $cwa.events registration outlives the scope it was made in, until its remover is called', async () => {
    const { events } = createCwaEventsDouble()
    const wrapper = vi.fn((_a, next: () => Promise<unknown>) => next())
    const scope = effectScope()
    const remove = scope.run(() => events.wrap('publish', wrapper, { priority: CWA_PRIORITY.INNERMOST }))!
    scope.stop()
    await events.run(PUBLISH, async () => undefined)

    remove()
    await events.run(PUBLISH, async () => undefined)

    expect(wrapper.mock.calls.length).toBe(1)
  })
})

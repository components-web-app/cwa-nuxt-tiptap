// A double of @cwa/nuxt's beta.2 events, `$cwa.events` and `useCwaEvents()`, with the dispatcher's events, priorities, time limits and wrapper rules, for specs that run without the module.
import { getCurrentScope, onScopeDispose } from 'vue'

export const CWA_PRIORITY = { OUTERMOST: 1000, DEFAULT: 0, INNERMOST: -1000 } as const
export const HANDLED_TIME_LIMIT = 2000
export const WRAPPER_TIME_LIMIT = 15000

export type CwaRestoreSource = 'trash' | 'history'
export type CwaAction
  = | { name: 'add', iri: string, targetIri: string }
    | { name: 'publish', iri: string, targetIri: string, at?: string }
    | { name: 'delete', iri: string, targetIri: string, recoverable: boolean }
    | { name: 'restore', iri: string, targetIri: string, from: CwaRestoreSource }
export type CwaActionName = CwaAction['name']

export interface CwaEventMap {
  'cwa:auth:signed-in': { payload: { user: unknown, method: unknown } }
  'cwa:auth:signed-out': { payload: undefined }
  'cwa:auth:session:ended': { payload: undefined }
  'cwa:auth:session:unauthorized': { payload: undefined }
  'cwa:auth:2fa:setup-required': { payload: undefined }
  'cwa:api:request:failed': { payload: unknown, answer: { response: unknown } }
  'cwa:api:request:succeeded': { payload: unknown }
  'cwa:resource:added': { payload: { iri: string, targetIri: string } }
  'cwa:resource:published': { payload: { iri: string, targetIri: string, at?: string } }
  'cwa:resource:deleted': { payload: { iri: string, targetIri: string, recoverable: boolean } }
  'cwa:resource:restored': { payload: { iri: string, targetIri: string, from: CwaRestoreSource } }
  'cwa:form:submitted': { payload: unknown }
  'cwa:remote:changed': { payload: unknown }
  'cwa:remote:removed': { payload: unknown, answer: () => Promise<void> }
  'cwa:admin:component:mounted': { payload: { iri: string, manageable: boolean } }
  'cwa:admin:component:updated': { payload: { iri: string } }
  'cwa:mercure:discovered': { payload: { link: string, answeredBy: string } }
  'cwa:mercure:received': { payload: { message: unknown }, answer: true }
}
export type CwaEventName = keyof CwaEventMap

export const CWA_EVENTS = {
  'cwa:auth:signed-in': 'told',
  'cwa:auth:signed-out': 'told',
  'cwa:auth:session:ended': 'told',
  'cwa:auth:session:unauthorized': 'told',
  'cwa:auth:2fa:setup-required': 'told',
  'cwa:api:request:failed': 'handled',
  'cwa:api:request:succeeded': 'told',
  'cwa:resource:added': 'told',
  'cwa:resource:published': 'told',
  'cwa:resource:deleted': 'told',
  'cwa:resource:restored': 'told',
  'cwa:form:submitted': 'told',
  'cwa:remote:changed': 'told',
  'cwa:remote:removed': 'handled',
  'cwa:admin:component:mounted': 'told',
  'cwa:admin:component:updated': 'told',
  'cwa:mercure:discovered': 'told',
  'cwa:mercure:received': 'handled',
} as const satisfies Record<CwaEventName, 'told' | 'handled'>

type Answer<N extends CwaEventName> = CwaEventMap[N] extends { answer: infer A } ? A : never
// eslint-disable-next-line @typescript-eslint/no-invalid-void-type
export type CwaEventHandler<N extends CwaEventName> = (payload: CwaEventMap[N]['payload']) => Answer<N> | void | Promise<Answer<N> | void>
export type CwaActionWrapper<A extends CwaActionName = CwaActionName> = (action: Extract<CwaAction, { name: A }>, next: () => Promise<unknown>) => Promise<unknown>
interface Options { priority?: number, scoped?: boolean }
interface Entry<F> { fn: F, priority: number, order: number }

export class CwaActionStopped extends Error {}
export class CwaActionRefused extends Error {}

export function unlessStopped<T>(fallback: T) {
  return (error: unknown): T => {
    if (!(error instanceof CwaActionStopped)) {
      throw error
    }
    return fallback
  }
}

export function createCwaEventsDouble() {
  const listeners = new Map<string, Entry<(payload: unknown) => unknown>[]>()
  const wrappers = new Map<string, Entry<CwaActionWrapper>[]>()
  let added = 0

  function add<F>(map: Map<string, Entry<F>[]>, name: string, fn: F, { priority = CWA_PRIORITY.DEFAULT, scoped }: Options) {
    const entry = { fn, priority, order: added++ }
    map.set(name, [...(map.get(name) ?? []), entry])
    const remove = () => {
      const left = (map.get(name) ?? []).filter(item => item !== entry)
      left.length ? map.set(name, left) : map.delete(name)
    }
    if (scoped && getCurrentScope()) {
      onScopeDispose(remove)
    }
    return remove
  }

  const sorted = <F>(map: Map<string, Entry<F>[]>, name: string) => [...(map.get(name) ?? [])].sort((a, b) => b.priority - a.priority || a.order - b.order)

  function within(wrapper: CwaActionWrapper, action: CwaAction, next: () => Promise<unknown>) {
    return new Promise<unknown>((resolve, reject) => {
      let stopped = false
      let entered = false
      let inner: Promise<unknown> | undefined
      const timer = setTimeout(() => {
        stopped = true
        reject(new CwaActionStopped(`A '${action.name}' wrapper did not continue within ${WRAPPER_TIME_LIMIT}ms.`))
      }, WRAPPER_TIME_LIMIT)
      const guardedNext = () => {
        clearTimeout(timer)
        if (stopped) {
          return Promise.reject(new CwaActionStopped(`The '${action.name}' action was stopped.`))
        }
        entered = true
        inner ??= next()
        return inner
      }
      Promise.resolve()
        .then(() => wrapper(action, guardedNext))
        .then(() => {
          clearTimeout(timer)
          if (stopped) {
            return
          }
          entered ? inner!.then(resolve, reject) : reject(new CwaActionStopped(`A '${action.name}' wrapper stopped the action.`))
        }, (error) => {
          clearTimeout(timer)
          if (stopped) {
            return
          }
          if (entered) {
            inner!.then(resolve, reject)
            return
          }
          reject(error instanceof CwaActionStopped ? error : new CwaActionStopped(`A '${action.name}' wrapper stopped the action: ${(error as Error)?.message ?? error}`, { cause: error }))
        })
    })
  }

  function answerOf(fn: (payload: unknown) => unknown, payload: unknown) {
    return new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), HANDLED_TIME_LIMIT)
      Promise.resolve()
        .then(() => fn(payload))
        .then((answer) => {
          clearTimeout(timer)
          resolve(answer ?? undefined)
        }, () => {
          clearTimeout(timer)
          resolve(undefined)
        })
    })
  }

  const events = {
    failures: [] as unknown[],
    on<N extends CwaEventName>(name: N, handler: CwaEventHandler<N>, options: Options = {}) {
      return add(listeners, name, handler as (payload: unknown) => unknown, options)
    },
    wrap<A extends CwaActionName>(name: A, wrapper: CwaActionWrapper<A>, options: Options = {}) {
      return add(wrappers, name, wrapper as unknown as CwaActionWrapper, options)
    },
    listens: (name: CwaEventName) => !!listeners.get(name)?.length,
    tell<N extends CwaEventName>(name: N, payload: CwaEventMap[N]['payload']) {
      for (const { fn } of sorted(listeners, name)) {
        try {
          const result = fn(payload)
          result instanceof Promise && result.catch(error => events.failures.push(error))
        }
        catch (error) {
          events.failures.push(error)
        }
      }
    },
    async ask<N extends CwaEventName>(name: N, payload: CwaEventMap[N]['payload']): Promise<Answer<N> | undefined> {
      for (const { fn } of sorted(listeners, name)) {
        const answer = await answerOf(fn, payload)
        if (answer !== undefined && answer !== false) {
          return answer as Answer<N>
        }
      }
      return undefined
    },
    async run<T>(action: CwaAction, perform: () => Promise<T>, { refused }: { refused?: (result: T) => boolean } = {}): Promise<T> {
      const chain = sorted(wrappers, action.name)
      const done: { result?: T, refused?: CwaActionRefused } = {}
      const step = async (index: number): Promise<unknown> => {
        const entry = chain[index]
        if (!entry) {
          done.result = await perform()
          if (refused?.(done.result)) {
            done.refused = new CwaActionRefused(`The '${action.name}' action was refused.`)
            throw done.refused
          }
          return done.result
        }
        return within(entry.fn, action, () => step(index + 1))
      }
      await step(0).catch((error) => {
        if (error !== done.refused) {
          throw error
        }
      })
      return done.result as T
    },
  }

  return {
    events,
    useCwaEvents: () => ({
      on: <N extends CwaEventName>(name: N, handler: CwaEventHandler<N>, options: { priority?: number } = {}) => events.on(name, handler, { ...options, scoped: true }),
      wrap: <A extends CwaActionName>(name: A, wrapper: CwaActionWrapper<A>, options: { priority?: number } = {}) => events.wrap(name, wrapper, { ...options, scoped: true }),
    }),
    async act<T>(action: CwaAction, perform: () => Promise<T>, confirm: () => Promise<boolean> = async () => true) {
      if (!await confirm()) {
        return undefined
      }
      return events.run(action, perform).catch(unlessStopped(undefined))
    },
  }
}

export type CwaEventsDouble = ReturnType<typeof createCwaEventsDouble>

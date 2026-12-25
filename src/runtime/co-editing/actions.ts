// Registers the one wrapper each publish, delete and restore runs through, innermost, so it sits right around the action.
export const WRAPPED = ['publish', 'delete', 'restore'] as const

export type WrappedName = typeof WRAPPED[number]

type Wrapper = (action: never, next: () => Promise<unknown>) => Promise<unknown>

export interface ActionEvents {
  wrap: (name: WrappedName, wrapper: Wrapper, options: { priority: number }) => unknown
}

export function wrapActions(events: ActionEvents, priority: number, run: (action: never, next: () => Promise<unknown>) => Promise<unknown>) {
  WRAPPED.forEach(name => events.wrap(name, run, { priority }))
}

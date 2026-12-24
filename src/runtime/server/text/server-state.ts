// Keeps what each of a text's servers is doing with it now beside its records, never in them: the windows whose typing it has not saved, those of them that only erased, its save, its applying of a change from outside and its holds; each server renews its own every 5 seconds, and one silent for 30 seconds drops out.
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import type { HoldReason } from '../../co-editing/records'

export interface Hold { reason: HoldReason, until: number, flushed?: true }
export interface Erased { window: number, ds: string }
export interface ServerState { typed: number[], erased: Erased[], saving: boolean, applying: boolean, holds: Record<string, Hold> }
export type ServerStates = Awareness

export const RENEW_MS = 5000
export const LEAVING = 'unload'
const IDLE: ServerState = { typed: [], erased: [], saving: false, applying: false, holds: {} }

export function createServerStates(records: Y.Doc): ServerStates {
  const states = new Awareness(records)
  states.setLocalState(IDLE)
  const renew = setInterval(() => states.getLocalState() && states.setLocalState(states.getLocalState()), RENEW_MS)
  renew.unref?.()
  states.on('destroy', () => clearInterval(renew))
  return states
}

const filled = (state: Partial<ServerState>): ServerState => ({ ...IDLE, ...state })

export const mineOf = (states: ServerStates) => filled(states.getLocalState() ?? {})

export function setMine(states: ServerStates, patch: Partial<ServerState>) {
  states.getLocalState() && states.setLocalState({ ...mineOf(states), ...patch })
}

export function serversOf(states: ServerStates) {
  return [...states.getStates()].filter(([server]) => server !== states.clientID).map(([server, state]) => ({ server, ...filled(state) }))
}

export function statesOf(states: ServerStates, { others = false } = {}) {
  return [...states.getStates()].filter(([client]) => !others || client !== states.clientID).map(([, state]) => filled(state))
}

export async function whileSaving<T>(states: ServerStates, save: () => Promise<T>) {
  setMine(states, { saving: true })
  try {
    return await save()
  }
  finally {
    setMine(states, { saving: false })
  }
}

export function leave(states: ServerStates, unlink: () => void = () => {}) {
  removeAwarenessStates(states, [states.clientID], LEAVING)
  unlink()
  states.destroy()
}

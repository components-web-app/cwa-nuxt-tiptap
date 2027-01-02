// The words the editor shows under a shared text: held by a lock, changed before a save, and why, with words that can't go back in where they were typed, gone, unreachable or waiting.
import { KEEPLESS_MESSAGE } from '../co-editing/conflict'
import type { Conflict } from '../co-editing/contracts'

export { WAITING_TEXT as WAITING } from '../co-editing/ladder'
export { UNREACHABLE_MESSAGE as UNREACHABLE } from '../co-editing/text-session'
export const HELD = 'Locked while a change elsewhere runs… What you type is kept until it is done.'
export const GONE = 'This text was deleted elsewhere.'

export function conflictMessage({ notice, keepless }: Pick<Conflict, 'notice' | 'keepless'>) {
  const changed = notice ? `This text was changed (${notice}) before your last edits were saved.` : 'This text was changed before your last edits were saved.'
  return keepless ? `${changed} ${KEEPLESS_MESSAGE}` : changed
}

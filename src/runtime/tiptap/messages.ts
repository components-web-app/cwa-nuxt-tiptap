// The words the editor shows under a shared text: held by a lock, changed before a save, not kept as the server didn't answer in time, gone, unreachable or waiting.
export { WAITING_TEXT as WAITING } from '../co-editing/ladder'
export { UNREACHABLE_MESSAGE as UNREACHABLE } from '../co-editing/text-session'
export const HELD = 'Locked while a change elsewhere runs… What you type is kept until it is done.'
export const GONE = 'This text was deleted elsewhere.'

export function conflictMessage(notice?: string, unkept?: boolean) {
  if (unkept) {
    return 'The server didn\'t answer in time, so your version wasn\'t kept. Choose again.'
  }
  return notice ? `This text was changed (${notice}) before your last edits were saved.` : 'This text was changed before your last edits were saved.'
}

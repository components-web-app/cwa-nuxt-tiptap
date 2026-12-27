// The words the editor shows under a shared text: held by a lock, changed before a save, gone, unreachable or waiting.
export const HELD = 'Locked while a change elsewhere runs… What you type goes in once it is done.'
export const GONE = 'This text was deleted elsewhere.'
export const UNREACHABLE = 'The server for this text can\'t be reached.'
export const WAITING = 'Waiting for the server…'

export function conflictMessage(notice?: string) {
  return notice ? `This text was changed (${notice}) before your last edits were saved.` : 'This text was changed before your last edits were saved.'
}

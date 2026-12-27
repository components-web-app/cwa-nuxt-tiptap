// Gone: the component was deleted or trashed, so every window is told, and nothing is saved or changed.
import type { OpDescription } from '../op'
import { noticeOf } from '../notice'

export function goneOp(): OpDescription {
  return {
    kind: 'gone',
    saveFirst: false,
    action: 'none',
    edit: async () => undefined,
    notice: () => noticeOf('gone'),
    readOnly: true,
  }
}

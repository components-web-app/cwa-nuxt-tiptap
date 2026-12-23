// Asks a window that typed whether to keep its text when a change from outside replaced it, as the server's view of the text names it, sends the answer to the site's server, and says when the text waits on someone's answer.
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { RecordsView } from './records'

export type ConflictSaver = Pick<CwaFieldSaver, 'conflict' | 'resolved'>
export interface Writer { self: boolean, user?: NonNullable<Parameters<CwaFieldSaver['conflict']>[0]['user']> }

export function askAboutReplaced(view: () => RecordsView | undefined, window: number, saver: ConflictSaver, send: (id: string, keeps: boolean) => void, writerOf: (id: string) => Writer | undefined = () => undefined, waiting: (on: boolean) => void = () => {}) {
  const answered = new Set<string>()
  let open: string | undefined
  let stopped = false

  function check() {
    if (stopped) {
      return
    }
    const question = view()?.question
    const asked = question && question.asked.includes(window) && !answered.has(question.id) ? question : undefined
    if (asked && writerOf(asked.id)?.self) {
      answered.add(asked.id)
      send(asked.id, false)
    }
    const mine = asked && !answered.has(asked.id) ? asked : undefined
    if (mine && open !== mine.id) {
      open = mine.id
      const answer = (keeps: boolean) => () => {
        answered.add(mine.id)
        open = undefined
        waiting(true)
        send(mine.id, keeps)
      }
      const user = writerOf(mine.id)?.user
      saver.conflict({ ...(user && { user }), value: mine.theirs, keepMine: answer(true), loadNew: answer(false) })
    }
    else if (!mine && open) {
      open = undefined
      saver.resolved()
    }
    waiting(!open && !!view()?.waits)
  }

  check()
  return {
    asking: () => open !== undefined,
    check,
    stop() {
      stopped = true
      open && saver.resolved()
      waiting(false)
    },
  }
}

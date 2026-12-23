// Asks a window that typed whether to keep its text when a change from outside replaced it, sends the answer to the site's server, and says when the text waits on someone's answer.
import type * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'

export const OUTSIDE = 'cwa:outside'

export interface Replaced { id: string, html: string | null | undefined, theirs: string, asked: number[], answered?: number[], until?: number, kept?: boolean }

export function waitsIn(map: Y.Map<unknown>) {
  const replaced = map.get('replaced') as Replaced | undefined
  return !!map.get('applying') || (!!replaced && !replaced.kept)
}

export type ConflictSaver = Pick<CwaFieldSaver, 'conflict' | 'resolved'>
export interface Writer { self: boolean, user?: NonNullable<Parameters<CwaFieldSaver['conflict']>[0]['user']> }

export function askAboutReplaced(doc: Y.Doc, saver: ConflictSaver, send: (id: string, keeps: boolean) => void, writerOf: (id: string) => Writer | undefined = () => undefined, waiting: (on: boolean) => void = () => {}) {
  const map = doc.getMap<unknown>(OUTSIDE)
  const answered = new Set<string>()
  let open: string | undefined

  function check() {
    const replaced = map.get('replaced') as Replaced | undefined
    const asked = replaced && !replaced.kept && replaced.asked.includes(doc.clientID) && !answered.has(replaced.id) ? replaced : undefined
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
    waiting(!open && waitsIn(map))
  }

  map.observe(check)
  check()
  return {
    asking: () => open !== undefined,
    check,
    stop() {
      map.unobserve(check)
      open && saver.resolved()
      waiting(false)
    },
  }
}

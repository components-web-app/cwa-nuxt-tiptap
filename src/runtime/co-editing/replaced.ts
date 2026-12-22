// Asks a window that typed whether to keep its text when a change from outside replaced it, and sends the answer to the site's server.
import type * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'

export const OUTSIDE = 'cwa:outside'

export interface Replaced { id: string, html: string | null | undefined, theirs: string, asked: number[], kept?: boolean }

export type ConflictSaver = Pick<CwaFieldSaver, 'conflict' | 'resolved'>
export interface Writer { self: boolean, user?: NonNullable<Parameters<CwaFieldSaver['conflict']>[0]['user']> }

export function askAboutReplaced(doc: Y.Doc, saver: ConflictSaver, keep: (id: string) => void, writerOf: (id: string) => Writer | undefined = () => undefined) {
  const map = doc.getMap<unknown>(OUTSIDE)
  const answered = new Set<string>()
  let open: string | undefined

  function check() {
    const replaced = map.get('replaced') as Replaced | undefined
    const mine = replaced && !replaced.kept && replaced.asked.includes(doc.clientID) && !answered.has(replaced.id) && !writerOf(replaced.id)?.self ? replaced : undefined
    if (mine && open !== mine.id) {
      open = mine.id
      const answer = (keeps: boolean) => () => {
        answered.add(mine.id)
        open = undefined
        keeps && keep(mine.id)
      }
      const user = writerOf(mine.id)?.user
      saver.conflict({ ...(user && { user }), value: mine.theirs, keepMine: answer(true), loadNew: answer(false) })
    }
    else if (!mine && open) {
      open = undefined
      saver.resolved()
    }
  }

  map.observe(check)
  check()
  return {
    asking: () => open !== undefined,
    check,
    stop() {
      map.unobserve(check)
      open && saver.resolved()
    },
  }
}

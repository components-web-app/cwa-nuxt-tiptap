// A text's newest generation as one relay knows it, from the owner, a hello or a loaded row, with every session on an older one told the new gen and closed.
import { parseRoom } from '../../co-editing/room-name'

export const genOf = (room: string) => parseRoom(room)?.gen ?? 0

export function createLineage({ newest = -1, windows, end }: { newest?: number, windows: () => { id: string, room: string }[], end: (conn: string, gen: number) => void }) {
  return {
    learn(gen: number) {
      if (gen <= newest) {
        return
      }
      newest = gen
      windows().filter(conn => genOf(conn.room) < gen).forEach(conn => end(conn.id, gen))
    },
    newerThan: (room: string) => newest > genOf(room) ? newest : undefined,
    newest: () => newest,
  }
}

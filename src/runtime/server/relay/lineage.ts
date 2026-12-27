// A text's newest generation as one relay knows it, from the owner, a hello or a loaded row, with every session on an older one told the new gen and closed, and every session on a room the text moved down from told the gen it moved to and closed, until that room's gen is learned again.
import { parseRoom } from '../../co-editing/room-name'

export const genOf = (room: string) => parseRoom(room)?.gen ?? 0

export function createLineage({ newest = -1, windows, end }: { newest?: number, windows: () => { id: string, room: string }[], end: (conn: string, gen: number) => void }) {
  const away = new Map<string, number>()
  return {
    learn(gen: number) {
      away.forEach((_, room) => genOf(room) <= gen && away.delete(room))
      if (gen <= newest) {
        return
      }
      newest = gen
      windows().filter(conn => genOf(conn.room) < gen).forEach(conn => end(conn.id, gen))
    },
    moved(room: string, gen: number) {
      away.set(room, gen)
      newest = gen
      windows().filter(conn => conn.room === room).forEach(conn => end(conn.id, gen))
    },
    newerThan: (room: string) => newest > genOf(room) ? newest : undefined,
    awayFrom: (room: string) => away.get(room),
    newest: () => newest,
  }
}

// Keeps, for a text's owner, who typed since a save covered them and whose cookie the next save goes with.
import type { Holder } from '../saving/proxy'
import type { People } from './people'
import type { Clock } from './ports'

export function createClaims({ server, clock, people }: { server: string, clock: Pick<Clock, 'now'>, people: Pick<People, 'usable' | 'holds'> }) {
  const claims = new Map<string, Holder & { at: number }>()

  return {
    typed({ server: at, conn }: Holder) {
      claims.set(conn, { server: at, conn, at: clock.now() })
    },
    left(conn: string) {
      claims.delete(conn)
    },
    closed(conn: string) {
      claims.delete(conn)
    },
    saved(takenAt: number) {
      claims.forEach((claim, conn) => claim.at <= takenAt && claims.delete(conn))
    },
    claimed: (conn: string) => claims.has(conn),
    typist(): Holder | undefined {
      const typed = [...claims.values()].filter(claim => people.usable(claim) && people.holds(claim))
      const latest = typed.sort((one, other) => Number(other.server === server) - Number(one.server === server) || other.at - one.at)[0]
      return latest && { server: latest.server, conn: latest.conn }
    },
  }
}

export type Claims = ReturnType<typeof createClaims>

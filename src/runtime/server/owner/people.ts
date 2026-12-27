// Keeps who a text's owner may save and read as: the connections on this server and the others, who claimed typing since a save, and who has stopped answering.
import type { Holder } from '../saving/proxy'

export const UNHEARD_RETRY_MS = 30_000
const TRIES = 2

export function createPeople({ server, clock, here }: { server: string, clock: { now: () => number }, here: () => Holder[] }) {
  const remote = new Map<string, Record<string, string>>()
  const claims = new Map<string, Holder & { at: number }>()
  const closed = new Set<string>()
  const unanswered = new Map<string, { count: number, server: string, at: number }>()

  const local = () => here()
  const holds = ({ server: at, conn }: Holder) => at === server ? local().some(held => held.conn === conn) : conn in (remote.get(at) ?? {})
  const usable = ({ conn }: Holder) => {
    const missed = unanswered.get(conn)
    return !closed.has(conn) && (!missed || missed.count < TRIES || clock.now() - missed.at >= UNHEARD_RETRY_MS)
  }
  const remoteHolders = () => [...remote].flatMap(([at, conns]) => Object.keys(conns).map(conn => ({ server: at, conn })))

  return {
    here(at: string, conns: Record<string, string>) {
      Object.keys(conns).forEach(conn => closed.delete(conn))
      if (at !== server) {
        Object.keys(conns).length ? remote.set(at, conns) : remote.delete(at)
      }
    },
    typed({ server: at, conn }: Holder) {
      closed.delete(conn)
      claims.set(conn, { server: at, conn, at: clock.now() })
    },
    left(conn: string) {
      claims.delete(conn)
    },
    closed(conn: string) {
      claims.delete(conn)
      closed.add(conn)
    },
    saved(takenAt: number) {
      claims.forEach((claim, conn) => claim.at <= takenAt && claims.delete(conn))
    },
    claimed: (conn: string) => claims.has(conn),
    typist(): Holder | undefined {
      const typed = [...claims.values()].filter(claim => usable(claim) && holds(claim))
      const latest = typed.sort((one, other) => Number(other.server === server) - Number(one.server === server) || other.at - one.at)[0]
      return latest && { server: latest.server, conn: latest.conn }
    },
    unheard({ server: at, conn }: Holder) {
      unanswered.set(conn, { count: (unanswered.get(conn)?.count ?? 0) + 1, server: at, at: clock.now() })
    },
    answering: ({ conn }: Holder) => !unanswered.has(conn),
    heardFrom(at: string) {
      unanswered.forEach((missed, conn) => missed.server === at && unanswered.delete(conn))
    },
    readers(): Holder[] {
      const all = [...local(), ...remoteHolders()].filter(usable)
      return [...new Map(all.map(({ server: at, conn }) => [conn, { server: at, conn }])).values()]
    },
    present: () => [...(local().length ? [server] : []), ...remote.keys()],
    async stillHere(check: (server: string) => Promise<boolean>) {
      const found = await Promise.all([...remote.keys()].map(async at => [at, await check(at)] as const))
      found.forEach(([at, still]) => still || remote.delete(at))
    },
  }
}

export type People = ReturnType<typeof createPeople>

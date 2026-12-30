// Keeps, for a text's owner, what each window changed since a save covered it: who typed, by their newest credit, until a save holds it or a newer credit from them names nothing, and whose cookie the next save goes with; each editor ID's person for the room's life; each connection's newest credit by its rising count, never again once that connection is refused, whose IDs and deletes then credit nobody; the server's own changes, credited to nobody or to whoever chose a Keep mine; every credit cleared once a landed save holds it; what others erased that a refused connection's take-out should leave erased; and whom a save names, a background save waiting a little for a credit not yet heard.
import * as Y from 'yjs'
import type { Messages } from '../../co-editing/protocol'
import { covers, rangesOf } from '../../co-editing/delete-sets'
import type { DeleteSet } from '../../co-editing/delete-sets'
import { contributorsOf } from '../saving/contributors'
import { MOST_CONTRIBUTORS } from '../saving/contributors-header'
import type { Change } from '../saving/contributors'
import type { Holder } from '../saving/proxy'
import type { People } from './people'
import type { Clock } from './ports'

export const CREDIT_WAIT_MS = 500

type Typed = Extract<Messages['op'], { type: 'typed' }>

interface Credit { user: string | null, sv: Map<number, number>, ds: DeleteSet, erased: DeleteSet }

export function createClaims({ server, clock, people, log = () => {} }: { server: string, clock: Pick<Clock, 'now' | 'after'>, people: Pick<People, 'usable' | 'holds'>, log?: (event: string, fields?: Record<string, unknown>) => void }) {
  const claims = new Map<string, Holder & { at: number }>()
  const credits = new Map<string, Credit>()
  let owns: Credit[] = []
  const high = new Map<string, number>()
  const refused = new Set<string>()
  const authors = new Map<number, string | null>()
  const waking = new Set<() => void>()

  const heard = () => waking.forEach(wake => wake())
  const found = (base: Y.Snapshot, now: Y.Snapshot) => contributorsOf(base, now, { authors, deletes: [...credits.values(), ...owns] })

  function heldBy(snapshot: Y.Snapshot, credit: Credit) {
    return [...credit.sv].every(([client, clock]) => (snapshot.sv.get(client) ?? 0) >= clock) && covers(snapshot, credit.ds) && covers(snapshot, credit.erased)
  }

  function creditOf(message: Typed): Credit | undefined {
    try {
      const { sv, ds } = Y.decodeSnapshot(message.credit)
      return { user: message.user, sv, ds, erased: Y.decodeSnapshot(message.erased).ds }
    }
    catch {
      return undefined
    }
  }

  function nextCredit(ms: number) {
    return new Promise<void>((resolve) => {
      const wake = () => {
        cancel()
        waking.delete(wake)
        resolve()
      }
      const cancel = clock.after(ms, wake)
      waking.add(wake)
    })
  }

  return {
    typed(message: Typed) {
      const credit = refused.has(message.conn) ? undefined : creditOf(message)
      if (!credit) {
        return false
      }
      const changed = credit.sv.size > 0 || rangesOf(credit.ds).size > 0
      const newer = message.seq > (high.get(message.conn) ?? 0)
      if (changed && message.seq >= (high.get(message.conn) ?? 0)) {
        claims.set(message.conn, { server: message.server, conn: message.conn, at: clock.now() })
      }
      else if (newer) {
        claims.delete(message.conn)
      }
      if (newer) {
        high.set(message.conn, message.seq)
        credit.sv.forEach((_, client) => authors.set(client, message.user))
        credits.set(message.conn, credit)
        heard()
      }
      return changed
    },
    own({ clients, ds }: Change, user: string | null = null) {
      clients.forEach(client => authors.set(client, user))
      rangesOf(ds).size && owns.push({ user, sv: new Map(), ds, erased: Y.createDeleteSet() })
      heard()
    },
    disown(conn: string, clientIds: number[]) {
      refused.add(conn)
      claims.delete(conn)
      const credit = credits.get(conn)
      credit && (credit.user = null)
      ;[...clientIds, ...credit?.sv.keys() ?? []].forEach(client => authors.set(client, null))
      heard()
    },
    left(conn: string) {
      claims.delete(conn)
    },
    closed(conn: string) {
      claims.delete(conn)
    },
    saved(takenAt: number, snapshot: Y.Snapshot) {
      claims.forEach((claim, conn) => claim.at <= takenAt && claims.delete(conn))
      credits.forEach((credit, conn) => heldBy(snapshot, credit) && credits.delete(conn))
      owns = owns.filter(own => !heldBy(snapshot, own))
    },
    claimed: (conn: string) => claims.has(conn),
    typist(): Holder | undefined {
      const typed = [...claims.values()].filter(claim => people.usable(claim) && people.holds(claim))
      const latest = typed.sort((one, other) => Number(other.server === server) - Number(one.server === server) || other.at - one.at)[0]
      return latest && { server: latest.server, conn: latest.conn }
    },
    erasedBesides(conn: string): DeleteSet {
      return Y.mergeDeleteSets([...credits].filter(([other]) => other !== conn && !refused.has(other)).flatMap(([, { ds, erased }]) => [ds, erased]))
    },
    async contributors(base: Y.Snapshot, now: Y.Snapshot, wait: boolean) {
      let named = found(base, now)
      const until = clock.now() + CREDIT_WAIT_MS
      while (wait && named.unexplained && clock.now() < until) {
        await nextCredit(until - clock.now())
        named = found(base, now)
      }
      named.unexplained && log('unattributed', { unexplained: named.unexplained, named: named.users.length })
      named.users.length > MOST_CONTRIBUTORS && log('contributors-capped', { count: named.users.length })
      return named.users.slice(0, MOST_CONTRIBUTORS)
    },
  }
}

export type Claims = ReturnType<typeof createClaims>

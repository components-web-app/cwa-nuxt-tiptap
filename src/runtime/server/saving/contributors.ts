// Works out whom a save names as having changed a text since the version it replaces: whoever inserted what it still holds of theirs, by the person each editor ID is credited to, and whoever took out what that version held, by each credited delete, with how much of the change no credit explains; and a change made between two snapshots, as the editor IDs that moved on and the deletes that are new.
import * as Y from 'yjs'
import { below, minus, overlap, rangesOf, sizeOf } from '../../co-editing/delete-sets'
import type { DeleteSet } from '../../co-editing/delete-sets'

export interface Change { clients: number[], ds: DeleteSet }

export interface Credits {
  authors: ReadonlyMap<number, string | null>
  deletes: readonly { user: string | null, ds: DeleteSet }[]
}

export function changeOf(before: Y.Snapshot, after: Y.Snapshot): Change {
  return { clients: [...after.sv].filter(([client, clock]) => clock > (before.sv.get(client) ?? 0)).map(([client]) => client), ds: minus(after.ds, before.ds) }
}

export function contributorsOf(base: Y.Snapshot, now: Y.Snapshot, { authors, deletes }: Credits) {
  const users = new Set<string>()
  let unexplained = 0
  now.sv.forEach((clock, client) => {
    const from = base.sv.get(client) ?? 0
    if (clock <= from) {
      return
    }
    const added = Y.createDeleteSet()
    rangesOf(added).set(client, [{ clock: from, len: clock - from }])
    const kept = sizeOf(minus(added, now.ds))
    const user = authors.get(client)
    kept && user && users.add(user)
    kept && user === undefined && (unexplained += kept)
  })
  const gone = minus(below(now.ds, base.sv), base.ds)
  deletes.forEach(({ user, ds }) => user && rangesOf(overlap(gone, ds)).size && users.add(user))
  unexplained += sizeOf(deletes.reduce((left, { ds }) => minus(left, ds), gone))
  return { users: [...users].sort(), unexplained }
}

// Counts a text's operations: one more for each, from Redis, starting at what Redis or its rows record, whichever is higher, and never twice from this owner, keeps what each of the latest eight ops its owner ran removed and the state its save held, apart from its Deletes, and keeps the latest eight Deletes among them that its rows record or its owner runs, and up to eight undone ones, since the oldest of those when there are eight, each once, oldest first, one undone winning over its other copies, naming only those not undone as run.
import type { DeletedAt, OpRan } from '../../co-editing/protocol'
import type { Redis } from './ports'

const DELETES_KEPT = 8
const RAN_KEPT = 8

function newest(known: readonly DeletedAt[], more: readonly DeletedAt[]) {
  const byOp = new Map<string, DeletedAt>()
  for (const one of [...known, ...more]) {
    byOp.get(one.opId)?.undone || byOp.set(one.opId, one)
  }
  const all = [...byOp.values()].sort((one, other) => one.ops - other.ops)
  const ran = all.filter(one => !one.undone).slice(-DELETES_KEPT)
  const from = ran.length === DELETES_KEPT ? ran[0]!.ops : -Infinity
  const undone = all.filter(one => one.undone && one.ops > from).slice(-DELETES_KEPT)
  return all.filter(one => ran.includes(one) || undone.includes(one))
}

export function createOpsCounter({ redis, key }: { redis: Pick<Redis, 'get' | 'incr'>, key: string }) {
  let last = 0
  let deletes: DeletedAt[] = []
  let ran: OpRan[] = []
  return {
    ops: () => last,
    ran: () => ran,
    opRan(at: OpRan) {
      ran = [...ran.filter(one => one.ops !== at.ops), at].sort((one, other) => one.ops - other.ops).slice(-RAN_KEPT)
    },
    deletes: () => deletes.filter(one => !one.undone),
    kept: () => deletes,
    deleted(at: DeletedAt) {
      deletes = newest(deletes, [at])
    },
    async counted() {
      const held = Number(await redis.get(key).catch(() => null))
      last = Math.max(last, Number.isSafeInteger(held) ? held : 0)
    },
    seen(ops: number, also: readonly DeletedAt[] = []) {
      last = Math.max(last, ops)
      deletes = newest(deletes, also)
    },
    async next() {
      const counted = await redis.incr(key).catch(() => 0)
      last = Math.max(counted, last + 1)
      return last
    },
  }
}

// Counts a text's operations: one more for each, from Redis, starting at what Redis or its rows record, whichever is higher, and never twice from this owner, counts an op finished once it ends, or once its rows or Redis name it, keeps what each of the latest eight ops removed, every part its rows record, or its owner's own last record in their place, and the state its save held, within 64 KB as base64, dropping the oldest, apart from its Deletes, and keeps the latest eight Deletes among them that its rows record or its owner runs, and up to eight undone ones, since the oldest of those when there are eight, each once, oldest first, one undone winning over its other copies, naming only those not undone as run.
import { removedByEither } from '../../co-editing/delete-sets'
import type { DeletedAt, OpRan } from '../../co-editing/protocol'
import type { Redis } from './ports'

const DELETES_KEPT = 8
const RAN_KEPT = 8
const RAN_BYTES = 65_536

const base64Length = (bytes: Uint8Array) => Math.ceil(bytes.length / 3) * 4
const sizeOf = (one: OpRan) => base64Length(one.saved) + base64Length(one.removed)

function latestRan(all: readonly OpRan[]) {
  const byOp = new Map<number, OpRan>()
  for (const one of all) {
    const known = byOp.get(one.ops)
    byOp.set(one.ops, known ? { ...one, removed: removedByEither(known.removed, one.removed) } : one)
  }
  const kept = [...byOp.values()].sort((one, other) => one.ops - other.ops).slice(-RAN_KEPT)
  let bytes = kept.reduce((sum, one) => sum + sizeOf(one), 0)
  while (bytes > RAN_BYTES) {
    bytes -= sizeOf(kept.shift()!)
  }
  return kept
}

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
  let running: number | undefined
  return {
    ops: () => last,
    finished: () => running === undefined ? last : running - 1,
    ran: () => ran,
    opRan(at: OpRan) {
      ran = latestRan([...ran.filter(one => one.ops !== at.ops), at])
    },
    opEnded(at: OpRan) {
      ran = latestRan([...ran.filter(one => one.ops !== at.ops), at])
      running === at.ops && (running = undefined)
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
    seen(ops: number, also: readonly DeletedAt[] = [], alsoRan: readonly OpRan[] = []) {
      last = Math.max(last, ops)
      deletes = newest(deletes, also)
      ran = latestRan([...alsoRan, ...ran])
    },
    async next() {
      const counted = await redis.incr(key).catch(() => 0)
      last = Math.max(counted, last + 1)
      running = last
      return last
    },
  }
}

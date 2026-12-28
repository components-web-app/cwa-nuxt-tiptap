// Sends a text owner's writes to the API, each with If-Match on the version it read: one that gets no answer, or a row write the API failed on, read back, landed only when its row holds its state for the version just read and that version's HTML, refused only when a re-read shows its row never took it, sent again over the same version when it may be, a create never sent twice, a content write never moved to another holder while its outcome is unknown, and no answer taken once the term has ended.
import type { Answer, OwnerRequest } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import type { Fresh } from '../owner/core'
import type { Holder } from './proxy'

export interface WriteOf {
  request: OwnerRequest
  state: string
  resend: boolean
  readBack: () => Promise<Fresh>
}

export type Written
  = | { is: 'landed', body: unknown, fresh?: Fresh }
    | { is: 'answered', answer: Answer }
    | { is: 'unsent', reason: string }
    | { is: 'unknown', fresh?: Fresh }
    | { is: 'stopped' }

export type ApiWrites = ReturnType<typeof createApiWrites>

const TRIES = 3
const STOPPED: Written = { is: 'stopped' }
const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300
const reasonOf = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason ?? 'refused'

function landedIn(fresh: Fresh | undefined, { request, state }: WriteOf) {
  const { htmlHash, forVersion } = request.body ?? {}
  return !!fresh && !fresh.gone && fresh.row?.state === state && fresh.row.htmlHash === htmlHash && (forVersion === undefined || (fresh.row.forVersion === forVersion && fresh.version === forVersion))
}

function holdsOurs(fresh: Fresh, { request, state }: WriteOf) {
  return !fresh.gone && fresh.row?.state === state && fresh.row.htmlHash === request.body?.htmlHash
}

export function createApiWrites({ acting, send, readers }: { acting: () => boolean, send: (request: OwnerRequest, holder: Holder) => Promise<Answer>, readers: () => Holder[] }) {
  async function write(of: WriteOf, holder: Holder | 'any'): Promise<Written> {
    const holders = holder === 'any' ? [...readers()] : [holder]
    const create = of.request.kind === 'createRow'
    const rowWrite = of.request.kind !== 'write'
    let at = 0
    let tries = 0
    let fresh: Fresh | undefined
    let unknown = false
    let reason = 'refused'
    const readBack = async (): Promise<Written | undefined> => {
      fresh = await of.readBack().catch(() => undefined)
      return !acting() ? STOPPED : landedIn(fresh, of) ? { is: 'landed', body: undefined, fresh } : undefined
    }
    while (at < holders.length && tries < TRIES) {
      if (!acting()) {
        return STOPPED
      }
      const answer = await send(of.request, holders[at]!)
      if (!acting()) {
        return STOPPED
      }
      if (ok(answer)) {
        return { is: 'landed', body: answer.body }
      }
      if (answer.status === MISDIRECTED) {
        reason = reasonOf(answer)
        if (holder !== 'any') {
          return unknown ? (await readBack()) ?? { is: 'unknown', fresh } : { is: 'unsent', reason }
        }
        holders.splice(at, 1)
        at %= Math.max(holders.length, 1)
        continue
      }
      const lost = answer.status === 0 || (rowWrite && answer.status >= 500)
      if (!lost && !create && !(unknown && answer.status === 412)) {
        return { is: 'answered', answer }
      }
      unknown = true
      tries++
      const read = await readBack()
      if (read) {
        return read
      }
      if (!lost) {
        return fresh && !create && !holdsOurs(fresh, of) ? { is: 'answered', answer } : { is: 'unknown', fresh }
      }
      if (!of.resend || fresh?.gone) {
        return { is: 'unknown', fresh }
      }
      at = (at + 1) % holders.length
    }
    return unknown ? { is: 'unknown', fresh } : { is: 'unsent', reason }
  }

  return { write }
}

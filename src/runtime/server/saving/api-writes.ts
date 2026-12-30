// Sends a text owner's writes to the API, each with If-Match on the version it read: one that gets no answer, or a row write the API failed on, read back, a row write landed only when its row holds its state for the version just read and that version's HTML, a content write when its row holds its state for the version it made or, written alone, when a version moved on from it holds its HTML in whatever form the API stored it, refused only when a re-read shows its row never took it, sent again over the same version when it may be, a create never sent twice, a content write never moved to another holder while its outcome is unknown, and no answer taken once the term has ended.
import type { Answer, WriteRequest } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import type { Fresh, Html } from '../owner/core'
import { Stopped } from '../owner/term'
import type { Term } from '../owner/term'
import type { TextBlobs } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Holder } from './proxy'

export interface WriteOf {
  request: WriteRequest
  state: string
  htmlHash: string
  html?: Html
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

type Same = (one: Html, other: Html) => boolean

const TRIES = 3
const STOPPED: Written = { is: 'stopped' }
const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300
const reasonOf = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason ?? 'refused'

function landedIn(fresh: Fresh | undefined, { request, state, htmlHash, html }: WriteOf, same: Same) {
  if (!fresh || fresh.gone) {
    return false
  }
  if (request.kind === 'write' && !request.body?.collaborationStates) {
    return html !== undefined && same(fresh.html, html) && (fresh.iri !== request.iri || `"${fresh.version}"` !== request.ifMatch)
  }
  const forVersion = request.kind === 'write' ? fresh.version : request.body?.forVersion
  return fresh.row?.state === state && fresh.row.htmlHash === htmlHash && (forVersion === undefined || (fresh.row.forVersion === forVersion && fresh.version === forVersion))
}

export function writtenRow(written: Written, blobs: TextBlobs): Row | undefined {
  if (written.is !== 'landed') {
    return undefined
  }
  return written.fresh ? (written.fresh.gone ? undefined : written.fresh.row) : readRow(written.body, blobs)
}

function holdsOurs(fresh: Fresh, { state }: WriteOf) {
  return !fresh.gone && fresh.row?.state === state
}

export function createApiWrites({ term, send, readers, same }: { term: Pick<Term, 'check' | 'answer'>, send: (request: WriteRequest, holder: Holder) => Promise<Answer>, readers: () => Holder[], same: Same }) {
  async function write(of: WriteOf, holder: Holder | 'any'): Promise<Written> {
    try {
      return await writing(of, holder)
    }
    catch (error) {
      if (error instanceof Stopped) {
        return STOPPED
      }
      throw error
    }
  }

  async function writing(of: WriteOf, holder: Holder | 'any'): Promise<Written> {
    const holders = holder === 'any' ? [...readers()] : [holder]
    const create = of.request.kind === 'createRow'
    const rowWrite = of.request.kind !== 'write'
    let at = 0
    let tries = 0
    let fresh: Fresh | undefined
    let unknown = false
    let reason = 'refused'
    const readBack = async (): Promise<Written | undefined> => {
      fresh = await term.answer(of.readBack().catch(() => undefined))
      return landedIn(fresh, of, same) ? { is: 'landed', body: undefined, fresh } : undefined
    }
    while (at < holders.length && tries < TRIES) {
      term.check()
      const answer = await term.answer(send(of.request, holders[at]!))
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

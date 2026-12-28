// Runs a text's saves one at a time, each with only the cookie it was given: sends its write while the owner holds the text, follows the API's answer to its one next step, and puts what the API stored into the room, with the op's edit a save carries, in one change once it lands; a save carrying an edit writes its HTML alone, then its row with the state it saved, and puts the edit in only once that row write wasn't refused, and is sent again when a re-read shows it never landed; a write found landed late that isn't the save's own is taken as the room's saved past only when the room holds all of it, and the save's words are then written over it; a save its queue calls stale, or whose target moved, once its write is out goes no further, and is tried again later from the room; a content write names whom it changes the text for, worked out once, a background one waiting a little for them, and the cleaning rule's change is the server's own.
import * as Y from 'yjs'
import { StateTooLarge } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Html, SaveInput, SaveOptions, SaveOutcome, Saved, Saver, SaverDeps, Target } from '../owner/core'
import { latest } from '../owner/reads'
import type { Holder } from './proxy'
import { meaningOf } from './answer'
import { pastOfRoom } from './adopt'
import { judge, stepOf } from './next-step'
import type { Step } from './next-step'
import { cleaned } from './cleaning'
import { buildWrite, sendWrite } from './write'
import type { Write } from './write'

const TRIES = 3

interface Landed { iri: string, draft: boolean, version: number, html: Html, row: Row | undefined | 'read' }

const ok = (status: number) => status >= 200 && status < 300

export function createSaver(deps: SaverDeps): Saver {
  const { field, iri: published } = deps.text
  let queue: Promise<unknown> = Promise.resolve()
  let cleanedLogged = false
  let uncleaned: string | undefined
  let invalidReported = false

  const blob = () => {
    const { gen, lineage } = deps.room()
    return { gen, lineage, term: deps.term(), server: deps.server, ops: deps.ops() }
  }

  function later(status: number, holder: Holder, alone: boolean): SaveOutcome {
    deps.reportFailed(status, holder)
    alone || deps.later(holder)
    return 'failed'
  }

  async function readRowOf(iri: string, holder: Holder) {
    const answer = await deps.request({ kind: 'rows', iri, background: true }, iri, holder)
    return ok(answer.status) ? readRow(((answer.body as { member?: unknown[] } | undefined)?.member ?? [])[0], deps.blobs) : undefined
  }

  function landedAt(write: Write, body: unknown, target: Target): Landed {
    if (write.request.kind !== 'write') {
      return { ...target, row: readRow(body, deps.blobs) ?? target.row }
    }
    const item = (body ?? {}) as Record<string, any>
    const iri = typeof item['@id'] === 'string' ? item['@id'] : target.iri
    const version = Number(item._metadata?.version)
    const row = target.row && target.iri === iri ? write.input.edit ? target.row : { ...deps.blobs.decode(write.state, write.htmlHash)!, iri: target.row.iri, version: target.row.version + 1, forVersion: version, htmlHash: write.htmlHash, state: write.state } : 'read'
    return { iri, draft: iri !== published, version, html: (field in item ? item[field] : write.input.html) ?? null, row }
  }

  async function landed(write: Write, holder: Holder, background: boolean, at: Landed, item: unknown): Promise<SaveOutcome> {
    const target = deps.room().target
    let row = at.row === 'read' ? await readRowOf(at.iri, holder) : at.row
    let saved: Saved = { y: write.input.y, snapshot: Y.decodeSnapshot(write.input.snapshot), html: at.html }
    uncleaned = undefined
    const clean = write.request.kind === 'write' && at.html !== write.input.html ? cleaned(Y.mergeUpdates([deps.room().saved.y, write.input.y]), at.html, deps.texts) : undefined
    clean && deps.credit(clean.change)
    const into = [write.input.edit, clean?.update].filter((update): update is Uint8Array => !!update)
    const next: Target = { iri: at.iri, draft: at.draft, publishable: target.publishable, version: at.version, html: at.html, row }
    if (write.input.edit) {
      saved = clean ? { y: clean.y, snapshot: clean.snapshot, html: at.html } : saved
      const written = await deps.writeRow(next, saved.y, at.html)
      if (written === 'refused') {
        return 'unsaved'
      }
      if (!deps.acting()) {
        return 'stopped'
      }
      row = written === 'unknown' ? row : written
    }
    into.length && deps.acting() && Y.applyUpdate(deps.room().doc, Y.mergeUpdates(into), deps.origin)
    if (clean) {
      cleanedLogged || deps.log?.('cleaned', { name: deps.room().name })
      cleanedLogged = true
    }
    if (clean && !write.input.edit) {
      const rewrite = row && await sendWrite(deps, { kind: 'writeRow', iri: at.iri, row: row.iri, ifMatch: `"${row.version}"`, background, body: { state: deps.blobs.encode({ ...blob(), y: clean.y }, deps.texts.hash(at.html)), htmlHash: deps.texts.hash(at.html) } }, holder)
      const rewritten = rewrite && ok(rewrite.status) ? readRow(rewrite.body, deps.blobs) : undefined
      if (rewritten) {
        row = rewritten
        saved = { y: clean.y, snapshot: clean.snapshot, html: at.html }
      }
      else {
        uncleaned = write.state
        saved = { ...saved, y: Y.mergeUpdates([write.input.y, clean.update]) }
      }
    }
    deps.retarget({ ...next, row }, saved)
    invalidReported = false
    deps.reportSaved(item)
    return 'saved'
  }

  async function reread(step: Extract<Step, { kind: 'reread' }>, holder: Holder) {
    const { fresh, draftGone } = await latest(iri => deps.fresh(iri, holder), step.iri, published)
    return { fresh, kind: draftGone ? 'draftGone' as const : step.judge }
  }

  async function attempt(input: SaveInput, holder: Holder, { alone = false, background = false, wait = false, stale = () => false }: SaveOptions): Promise<SaveOutcome> {
    if (!deps.acting()) {
      return 'stopped'
    }
    if (Y.equalSnapshots(Y.decodeSnapshot(input.snapshot), deps.room().saved.snapshot)) {
      return 'nothing'
    }
    deps.reportSaving()
    const sent = new Map<string, Write>()
    let listed: string[] | undefined
    for (let tries = 0; tries < TRIES; tries++) {
      const target = deps.room().target
      let write: Write
      try {
        write = buildWrite({ input, target, field, blob: blob(), blobs: deps.blobs, hash: deps.texts.hash, background })
      }
      catch (error) {
        if (!(error instanceof StateTooLarge)) {
          throw error
        }
        deps.log?.('tooLarge', { size: error.size })
        deps.reportFailed(413, holder)
        return 'failed'
      }
      if (write.request.kind === 'write') {
        listed ??= await deps.contributors(deps.room().saved.snapshot, Y.decodeSnapshot(input.snapshot), wait)
        if (!deps.acting()) {
          return 'stopped'
        }
        if (stale() || deps.room().target !== target) {
          alone || deps.later(holder)
          return 'failed'
        }
        write = listed.length ? { ...write, request: { ...write.request, contributors: listed } } : write
      }
      sent.set(write.state, write)
      const answer = await sendWrite(deps, write.request, holder)
      if (!answer || !deps.acting()) {
        return 'stopped'
      }
      const step = stepOf(meaningOf(answer, { kind: write.request.kind, iri: target.iri, published }), { iri: target.iri, published })
      switch (step.kind) {
        case 'landed':
          return landed(write, holder, background, landedAt(write, answer.body, target), answer.body)
        case 'gone':
          alone || deps.gone()
          return 'gone'
        case 'refuse':
          deps.reportFailed(step.status, holder)
          alone || deps.refuse(holder)
          return 'refused'
        case 'fail':
          if (!invalidReported) {
            deps.reportFailed(step.status, holder)
            deps.log?.('invalid', { status: step.status, reason: step.reason, signed: !!write.request.contributors })
          }
          invalidReported = true
          return 'failed'
        case 'later':
          return later(step.status, holder, alone)
        case 'unsaved':
          return 'unsaved'
      }
      const read = await reread(step, holder).catch((error: { status?: number }) => ({ failed: error?.status ?? 0 }))
      if (!deps.acting()) {
        return 'stopped'
      }
      if ('failed' in read) {
        return later(read.failed, holder, alone)
      }
      const room = deps.room()
      if (stale() || room.target !== target) {
        alone || deps.later(holder)
        return 'failed'
      }
      const judged = judge(read.kind, read.fresh, { target: room.target, savedHtml: room.saved.html, lineage: room.lineage, term: deps.term(), hash: deps.texts.hash, sent: state => sent.get(state), uncleaned, ...(input.edit && { alone: { html: input.html, state: write.state } }) })
      switch (judged.is) {
        case 'gone':
          alone || deps.gone()
          return 'gone'
        case 'higher':
          deps.higher(judged.row)
          return 'stopped'
        case 'ours': {
          const fresh = read.fresh as Extract<typeof read.fresh, { gone: false }>
          return landed(sent.get(judged.state)!, holder, background, { iri: fresh.iri, draft: fresh.draft, version: fresh.version, html: fresh.html, row: fresh.row }, fresh.item)
        }
        case 'notLanded':
          if (!input.edit) {
            return later(0, holder, alone)
          }
          break
        case 'outside': {
          const past = pastOfRoom(judged.fresh, room, deps.texts.hash)
          if (past) {
            past.moved && deps.retarget(past.target, past.saved)
            break
          }
          alone || deps.outside(judged.fresh)
          return 'outside'
        }
        case 'adopt':
          deps.retarget(judged.target)
      }
    }
    return later(412, holder, alone)
  }

  return {
    save(input, holder, options = {}) {
      const run = queue.then(() => attempt(input, holder, options))
      queue = run.catch(() => {})
      return run
    },
  }
}

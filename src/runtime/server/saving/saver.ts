// Runs a text's saves one at a time, each with only the cookie it was given and on the room it began with, stopping with nothing more sent, put in or reported once the owner's term ends at any await: sends its write through the API writes, follows the API's answer to its one next step, and puts what the API stored into the room through its room entry, with the op's edit a save carries, in one change once it lands; a save carrying an edit writes its HTML alone, then its row with the state it saved, and puts the edit in only once that row write wasn't refused; a state written alone and read back as landed keeps the target it was written for; a write whose outcome stays unknown is judged by what the API holds, and left to be tried again later when nothing there moved; a write found landed late that isn't the save's own is taken as the room's saved past only when the room holds all of it, and the save's words are then written over it; a save its queue calls stale, or whose target moved, once its write is out goes no further, and is tried again later from the room; a content write names whom it changes the text for, worked out once, a background one waiting a little for them, and the cleaning rule's change, made only when the API stored another text than was sent and not just another form of it, is the server's own.
import * as Y from 'yjs'
import { StateTooLarge } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Fresh, Html, SaveInput, SaveOptions, SaveOutcome, Saved, Saver, SaverDeps, Target, TextRoom } from '../owner/core'
import { latest } from '../owner/reads'
import { Stopped } from '../owner/term'
import type { Holder } from './proxy'
import { meaningOf } from './answer'
import { pastOfRoom } from './adopt'
import { writtenRow } from './api-writes'
import { judge, stepOf } from './next-step'
import type { Judge, Step } from './next-step'
import { cleaned } from './cleaning'
import { buildWrite } from './write'
import type { Write } from './write'

const TRIES = 3

interface Landed { iri: string, draft: boolean, version: number, html: Html, row: Row | undefined | 'read' }

const ok = (status: number) => status >= 200 && status < 300
const unmoved = (fresh: Fresh, target: Target) => !fresh.gone && fresh.iri === target.iri && fresh.version === target.version && fresh.row?.version === target.row?.version

export function createSaver(deps: SaverDeps): Saver {
  const { field, iri: published } = deps.text
  let queue: Promise<unknown> = Promise.resolve()
  let cleanedLogged = false
  let uncleaned: string | undefined
  let invalidReported = false

  const blob = ({ gen, lineage }: TextRoom) => ({ gen, lineage, term: deps.term.term, server: deps.server, ops: deps.ops(), deletes: deps.deletes(), ran: deps.ran() })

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

  async function landed(room: TextRoom, write: Write, holder: Holder, background: boolean, at: Landed, item: unknown): Promise<SaveOutcome> {
    const target = room.target
    let row = at.row === 'read' ? await readRowOf(at.iri, holder) : at.row
    let saved: Saved = { y: write.input.y, snapshot: Y.decodeSnapshot(write.input.snapshot), html: at.html }
    uncleaned = undefined
    const clean = write.request.kind === 'write' && !deps.texts.same(at.html, write.input.html) ? cleaned(Y.mergeUpdates([room.saved.y, write.input.y]), at.html, deps.texts) : undefined
    clean && deps.credit(clean.change)
    const into = [write.input.edit, clean?.update].filter((update): update is Uint8Array => !!update)
    const next: Target = { iri: at.iri, draft: at.draft, publishable: target.publishable, version: at.version, html: at.html, row }
    if (write.input.edit) {
      saved = clean ? { y: clean.y, snapshot: clean.snapshot, html: at.html } : saved
      const written = await deps.term.answer(deps.writeRow(next, saved.y, at.html))
      if (written === 'refused') {
        return 'unsaved'
      }
      row = written === 'unknown' ? row : written
    }
    if (into.length && !deps.entry.landed(room, write.input.y, into)) {
      deps.term.check()
      return 'failed'
    }
    if (clean) {
      cleanedLogged || deps.log?.('cleaned', { name: room.name })
      cleanedLogged = true
    }
    if (clean && !write.input.edit) {
      const htmlHash = deps.texts.hash(at.html)
      const state = deps.blobs.encode({ ...blob(room), y: clean.y }, htmlHash)
      const rewrite = row && await deps.write({ request: { kind: 'writeRow', iri: at.iri, row: row.iri, ifMatch: `"${row.version}"`, background, body: { state, htmlHash } }, state, htmlHash, resend: true, readBack: () => deps.fresh(at.iri, holder) }, holder)
      deps.term.check()
      const rewritten = rewrite && writtenRow(rewrite, deps.blobs)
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

  async function attempt(input: SaveInput, holder: Holder, options: SaveOptions): Promise<SaveOutcome> {
    try {
      deps.term.check()
      return await attemptIn(deps.room(), input, holder, options)
    }
    catch (error) {
      if (error instanceof Stopped) {
        return 'stopped'
      }
      throw error
    }
  }

  async function attemptIn(room: TextRoom, input: SaveInput, holder: Holder, { alone = false, background = false, wait = false, stale = () => false }: SaveOptions): Promise<SaveOutcome> {
    if (Y.equalSnapshots(Y.decodeSnapshot(input.snapshot), room.saved.snapshot)) {
      return 'nothing'
    }
    deps.reportSaving()
    let listed: string[] | undefined
    for (let tries = 0; tries < TRIES; tries++) {
      const target = room.target
      let draftGone = false
      const readBack = async () => {
        const read = await latest(iri => deps.fresh(iri, holder), target.iri, published)
        draftGone = read.draftGone
        return read.fresh
      }
      let write: Write
      try {
        write = buildWrite({ input, target, field, blob: blob(room), blobs: deps.blobs, texts: deps.texts, background, readBack })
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
        listed ??= await deps.contributors(room.saved.snapshot, Y.decodeSnapshot(input.snapshot), wait)
        if (stale() || room.target !== target) {
          alone || deps.later(holder)
          return 'failed'
        }
        write = listed.length ? { ...write, request: { ...write.request, contributors: listed } } : write
      }
      const written = await deps.write(write, holder)
      if (written.is === 'stopped') {
        return 'stopped'
      }
      if (written.is === 'landed') {
        const at = written.fresh && !written.fresh.gone ? written.fresh : undefined
        if (at && write.request.kind !== 'write') {
          return landed(room, write, holder, background, { ...target, row: at.row }, undefined)
        }
        return at ? landed(room, write, holder, background, { iri: at.iri, draft: at.draft, version: at.version, html: at.html, row: at.row }, at.item) : landed(room, write, holder, background, landedAt(write, written.body, target), written.body)
      }
      if (written.is === 'unsent') {
        return 'unsaved'
      }
      let read: { fresh: Fresh, kind: Judge }
      if (written.is === 'unknown') {
        if (!written.fresh) {
          return later(0, holder, alone)
        }
        read = { fresh: written.fresh, kind: draftGone ? 'draftGone' : 'conflict' }
      }
      else {
        const step = stepOf(meaningOf(written.answer, { kind: write.request.kind, iri: target.iri, published }), { iri: target.iri, published })
        switch (step.kind) {
          case 'landed':
            return landed(room, write, holder, background, landedAt(write, written.answer.body, target), written.answer.body)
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
        const reading = await deps.term.answer(reread(step, holder).catch((error: { status?: number }) => ({ failed: error?.status ?? 0 })))
        if ('failed' in reading) {
          return later(reading.failed, holder, alone)
        }
        read = reading
      }
      if (stale() || room.target !== target) {
        alone || deps.later(holder)
        return 'failed'
      }
      if (written.is === 'unknown' && unmoved(read.fresh, target)) {
        return later(0, holder, alone)
      }
      const judged = judge(read.kind, read.fresh, { target: room.target, savedHtml: room.saved.html, lineage: room.lineage, term: deps.term.term, hash: deps.texts.hash, uncleaned })
      switch (judged.is) {
        case 'gone':
          alone || deps.gone()
          return 'gone'
        case 'higher':
          deps.higher(judged.row)
          return 'stopped'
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

// Runs a text's saves one at a time, each as the one who typed, or, failing them, someone else on the text, and while an op holds saves keeps who left so they are saved as once it ends, a save asked before the hold that would start during it, or a state an earlier op took, being saved once it ends.
import * as Y from 'yjs'
import type { Holder } from '../saving/proxy'
import type { OpBody, OwnerTexts, SaveInput, SaveOutcome, Saver, TextRoom } from './core'
import type { Claims } from './claims'
import type { People } from './people'

const SAVE_TRIES = 2

export function createSaveQueue({ clock, people, claims, saver, room, acting, dirty, texts, send, log }: {
  clock: { now: () => number }
  people: Pick<People, 'readers'>
  claims: Pick<Claims, 'typist' | 'saved' | 'left'>
  saver: () => Saver
  room: () => TextRoom | undefined
  acting: () => boolean
  dirty: () => boolean
  texts: OwnerTexts
  send: (body: OpBody) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}) {
  let queue: Promise<unknown> = Promise.resolve()
  let held = false
  let holds = 0
  let leaver: Holder | undefined
  let missed = false

  function save(input: SaveInput | undefined, holder?: Holder, alone = false): Promise<SaveOutcome> {
    const asked = holds
    if (!input && held) {
      holder && (leaver = holder)
      return Promise.resolve('unsaved')
    }
    const run = queue.then(async (): Promise<SaveOutcome> => {
      const now = room()
      if (!now || !acting()) {
        return 'stopped'
      }
      if (!input && held) {
        holder && (leaver = holder)
        missed = true
        return 'unsaved'
      }
      if (held && asked !== holds) {
        missed = true
        return 'unsaved'
      }
      if (!input && !dirty()) {
        return 'nothing'
      }
      const given = holder ?? leaver
      leaver = undefined
      const taken = input ?? { y: Y.encodeStateAsUpdate(now.doc), snapshot: Y.encodeSnapshot(Y.snapshot(now.doc)), html: texts.toHtml(now.doc) }
      const takenAt = clock.now()
      const passed = new Set<string>()
      for (let tries = 0; tries < SAVE_TRIES; tries++) {
        const chosen = given ?? claims.typist()
        const by = chosen ?? people.readers().find(({ conn }) => !passed.has(conn))
        if (!by) {
          return 'unsaved'
        }
        const outcome = await saver().save(taken, by, { alone, background: !chosen })
        const after = room()
        if (outcome === 'saved' && after) {
          claims.saved(takenAt)
          send({ type: 'saved', room: after.name, version: after.target.row?.version ?? 0, snapshot: taken.snapshot })
          log?.('saved', { room: after.name, version: after.target.version })
        }
        if (outcome !== 'unsaved' || given) {
          return outcome
        }
        passed.add(by.conn)
        chosen && claims.left(by.conn)
      }
      return 'unsaved'
    })
    queue = run.catch(() => {})
    return run
  }

  return {
    save,
    hold(on: boolean) {
      on && holds++
      held = on
      if (!on && missed) {
        missed = false
        save(undefined)
      }
    },
  }
}

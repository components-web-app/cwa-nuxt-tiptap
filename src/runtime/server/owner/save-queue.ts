// Runs a text's saves one at a time while the owner's term holds, stopping quietly once it ends, an autosave waiting a little for the credits of what it holds, each as the one who typed, or, failing them, someone else on the text, a state given to it sent only while no later op has locked, the room saved in its place otherwise, and every save going no further once a later op locks, and while an op holds saves keeps who left so they are saved as once it ends, a save asked before the hold that would start during it being saved once it ends.
import * as Y from 'yjs'
import type { Holder } from '../saving/proxy'
import type { OpBody, OwnerTexts, SaveInput, SaveOutcome, Saver, TextRoom } from './core'
import type { Claims } from './unsaved'
import type { People } from './people'
import { Stopped } from './term'
import type { Term } from './term'

const SAVE_TRIES = 2

export function createSaveQueue({ clock, people, claims, saver, room, ops, term, dirty, texts, send, log }: {
  clock: { now: () => number }
  people: Pick<People, 'readers'>
  claims: Pick<Claims, 'typist' | 'saved' | 'left'>
  saver: () => Saver
  room: () => TextRoom | undefined
  ops: () => number
  term: Pick<Term, 'check'>
  dirty: () => boolean
  texts: OwnerTexts
  send: (body: OpBody) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}) {
  let queue: Promise<unknown> = Promise.resolve()
  let held = false
  let leaver: Holder | undefined
  let missed = false

  function save(input: SaveInput | undefined, holder?: Holder, alone = false, wait = false): Promise<SaveOutcome> {
    if (!input && held) {
      holder && (leaver = holder)
      return Promise.resolve('unsaved')
    }
    const asked = ops()
    const run = queue.then(() => saving(input, holder, alone, wait, asked)).catch((error: unknown) => {
      if (error instanceof Stopped) {
        return 'stopped' as const
      }
      throw error
    })
    queue = run.catch(() => {})
    return run
  }

  async function saving(input: SaveInput | undefined, holder: Holder | undefined, alone: boolean, wait: boolean, asked: number): Promise<SaveOutcome> {
    term.check()
    const now = room()
    if (!now) {
      return 'stopped'
    }
    const current = ops() === asked ? input : undefined
    if (!current && held) {
      holder && (leaver = holder)
      missed = true
      return 'unsaved'
    }
    if (!current && !dirty()) {
      return 'nothing'
    }
    const given = holder ?? leaver
    leaver = undefined
    const taken = current ?? { y: Y.encodeStateAsUpdate(now.doc), snapshot: Y.encodeSnapshot(Y.snapshot(now.doc)), html: texts.toHtml(now.doc) }
    const takenAt = clock.now()
    const since = ops()
    const stale = () => ops() !== since
    const passed = new Set<string>()
    for (let tries = 0; tries < SAVE_TRIES; tries++) {
      const chosen = given ?? claims.typist()
      const by = chosen ?? people.readers().find(({ conn }) => !passed.has(conn))
      if (!by) {
        return 'unsaved'
      }
      const outcome = await saver().save(taken, by, { alone, background: !chosen, wait, stale })
      const after = room()
      if (outcome === 'saved' && after) {
        claims.saved(takenAt, Y.decodeSnapshot(taken.snapshot))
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
  }

  return {
    save,
    hold(on: boolean) {
      held = on
      if (!on && missed) {
        missed = false
        save(undefined)
      }
    },
  }
}

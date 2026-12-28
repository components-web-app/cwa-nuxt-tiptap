// Saves what everyone typed before an operation's lock, as someone who typed: the op runs only if this save lands, and a save that meets an outside write is dropped, its write, the live version's when the draft went, settling the target and becoming the op's edit.
import type { OwnerCore } from '../owner/core'
import type { OpContext, OpDescription } from './op'
import type { Run } from './pipeline'
import { inputOf, stateOf, targetOf } from './edit'
import { latest } from '../owner/reads'

const CUT_SAVE_MS = 10_000

export class Aborted extends Error {}

function within<T>(core: OwnerCore, promise: Promise<T>, ms: number, fallback: T) {
  return new Promise<T>((resolve) => {
    const cancel = core.clock.after(ms, () => resolve(fallback))
    promise.then(value => (cancel(), resolve(value)), () => (cancel(), resolve(fallback)))
  })
}

export async function cutSave(core: OwnerCore, run: Run, desc: OpDescription, gone: () => void): Promise<OpContext['cut']> {
  if (!desc.saveFirst) {
    return { landed: false, stored: core.room().saved.html }
  }
  if (!core.acting()) {
    throw new Aborted('stood down')
  }
  const outcome = await within(core, core.save(inputOf(stateOf(core)), core.typist()), CUT_SAVE_MS, 'failed')
  if (outcome === 'saved' || outcome === 'nothing') {
    return { landed: true, stored: core.room().saved.html }
  }
  if (outcome !== 'outside') {
    throw new Aborted(outcome)
  }
  const { fresh } = await latest(core.fresh, core.room().target.iri, core.text.iri)
  if (fresh.gone) {
    gone()
    throw new Aborted('gone')
  }
  core.retarget(targetOf(core, fresh))
  run.folded = { fresh, target: core.room().target }
  return { landed: false, stored: core.room().saved.html }
}

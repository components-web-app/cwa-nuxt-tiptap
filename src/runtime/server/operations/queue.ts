// Runs a text's operations one at a time, first in, first out but for one put first, from the owner's memory, failing any a window waits on that waits more than 12 s.
import type { Clock } from '../owner/ports'

export const QUEUE_MS = 12_000

export interface Job { id: string, run: () => Promise<void>, fail: (reason: string) => void, patient?: boolean }

export function createQueue(clock: Clock) {
  const waiting: { job: Job, cancel: () => void }[] = []
  let running: Job | undefined
  let open = false

  function next() {
    if (running || !open) {
      return
    }
    const first = waiting.shift()
    if (!first) {
      return
    }
    first.cancel()
    running = first.job
    first.job.run().catch(() => {}).finally(() => {
      running = undefined
      next()
    })
  }

  return {
    add(job: Job, first = false) {
      const entry = {
        job,
        cancel: job.patient
          ? () => {}
          : clock.after(QUEUE_MS, () => {
              const at = waiting.indexOf(entry)
              if (at >= 0) {
                waiting.splice(at, 1)
                job.fail('busy')
              }
            }),
      }
      first ? waiting.unshift(entry) : waiting.push(entry)
      next()
    },
    waiting: (which: (job: Job) => boolean) => waiting.some(({ job }) => which(job)),
    drop(which: (job: Job) => boolean) {
      waiting.filter(({ job }) => which(job)).forEach((entry) => {
        entry.cancel()
        waiting.splice(waiting.indexOf(entry), 1)
      })
    },
    get running() {
      return running
    },
    open() {
      open = true
      next()
    },
    stop(reason: string) {
      open = false
      waiting.splice(0).forEach(({ job, cancel }) => {
        cancel()
        job.fail(reason)
      })
    },
  }
}

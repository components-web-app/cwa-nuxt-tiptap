// Runs a text's re-reads one at a time and at most once a gap, so a window asking again and again costs one more read, not one each.
interface Waiting<T> { askers: T[], done: Promise<void>, resolve: () => void, reject: (error: unknown) => void }

export function coalesce<T>(run: (who: T) => Promise<void>, gapMs: number, usable: (who: T) => boolean = () => true) {
  let running = false
  let lastStart = -Infinity
  let waiting: Waiting<T> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  function next() {
    if (running || !waiting || timer) {
      return
    }
    const wait = lastStart + gapMs - Date.now()
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = undefined
        next()
      }, wait)
      return
    }
    const { askers, resolve, reject } = waiting
    waiting = undefined
    const who = askers.findLast(usable)
    if (who === undefined) {
      resolve()
      return
    }
    running = true
    lastStart = Date.now()
    run(who).then(resolve, reject).finally(() => {
      running = false
      next()
    })
  }

  return (who: T) => {
    if (waiting) {
      waiting.askers.push(who)
      return waiting.done
    }
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const done = new Promise<void>((yes, no) => {
      resolve = yes
      reject = no
    })
    waiting = { askers: [who], done, resolve, reject }
    next()
    return done
  }
}

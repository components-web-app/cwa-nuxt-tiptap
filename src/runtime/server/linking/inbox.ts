// Hands one stream's messages to its handler in the order heard, one at a time, holding them until it opens and dropping them once it closes.
export function createInbox<M>() {
  const held: M[] = []
  let handle: ((message: M) => void | Promise<void>) | undefined
  let busy = false
  let closed = false

  const done = () => {
    busy = false
    drain()
  }

  function drain() {
    while (handle && !busy && held.length > 0) {
      let turn: void | Promise<void>
      try {
        turn = handle(held.shift()!)
      }
      catch {
        continue
      }
      if (turn) {
        busy = true
        turn.then(done, done)
      }
    }
  }

  return {
    put(message: M) {
      if (!closed) {
        held.push(message)
        drain()
      }
    },
    open(next: (message: M) => void | Promise<void>) {
      handle = next
      drain()
    },
    close() {
      closed = true
      held.length = 0
    },
  }
}

// The joins a session keeps after it lets its text go: the one whose save the server still owes, held open for its answer or 10 s while it still answers locks, and one opened only to ask the server to save.
import * as Y from 'yjs'
import type { JoinHandlers, OpenJoin } from './join'
import { encodeMessage } from './protocol'
import type { serverSaves } from './saves'
import { FLUSH_MS } from './saves'

type Saves = ReturnType<typeof serverSaves>

export interface HeldOpenDeps {
  saves: () => Saves
  open: (handlers: JoinHandlers) => OpenJoin
  joining: () => boolean
}

export function heldOpen({ saves, open, joining }: HeldOpenDeps) {
  let lingering: { join: OpenJoin, letGo: () => void } | undefined
  let asking: OpenJoin | undefined

  function heard(join: OpenJoin, payload: string) {
    if (join !== lingering?.join && join !== asking) {
      return false
    }
    saves().heard(payload) && join === lingering?.join && !saves().waiting() && lingering.letGo()
    return true
  }

  const quiet: JoinHandlers = {
    synced: () => saves().joined(),
    message: (join, message) => message.type === 'lock' && join.provider.sendStateless(encodeMessage('fromWindow', { type: 'locked', opId: message.opId, sv: Y.encodeStateVector(join.doc), seen: Y.encodeSnapshot(Y.snapshot(join.doc)) })),
    payload: heard,
    updated: () => {},
    ended: () => {},
    waiting: () => {},
    unreachable: () => {},
  }

  return {
    heard,
    provider: () => [lingering?.join, asking].find(join => join?.synced)?.provider,
    linger(join: OpenJoin) {
      lingering?.letGo()
      const release = join.hold()
      const timer = setTimeout(() => {
        saves().unanswered()
        letGo()
      }, FLUSH_MS)
      const letGo = () => {
        clearTimeout(timer)
        lingering?.join === join && (lingering = undefined)
        release()
      }
      lingering = { join, letGo }
    },
    ask() {
      if (asking || lingering || joining()) {
        return () => {}
      }
      const join = asking = open(quiet)
      return () => {
        asking === join && (asking = undefined)
        join.end('unmount')
      }
    },
  }
}

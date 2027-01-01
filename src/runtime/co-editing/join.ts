// One join of a text: a fresh doc on a new session-aware provider writing under the editor ID the server issued it and naming the pairs it may send, its deadline to sync, and its end on a drop, a close, a refusal, a refusal while Redis is lost or to be tried again read as a close, a refusal of an editor ID already in use read as an update the room would not take, an update the room would not take or the session's say, with its provider destroyed at once unless an action still holds it.
import { WebSocketStatus } from '@hocuspocus/provider'
import * as Y from 'yjs'
import type { Join, JoinEnd } from './contracts'
import { ownChanges } from './own-changes'
import type { OwnChanges } from './own-changes'
import { decodeMessage, encodeMessage } from './protocol'
import type { Messages } from './protocol'
import { roomName } from './room-name'
import { CUT_REASON, GONE_REASON, REDIS_REASON, TRY_AGAIN_REASON, UNAPPLIED_REASON } from './shared-text'
import type { Issued } from './shared-text'
import { JOIN_MS, onSocket, open } from './socket'

export interface OpenJoin extends Join {
  text: string
  gen: number
  synced: boolean
  own: OwnChanges
  hold: () => () => void
}

export interface JoinHandlers {
  synced: (join: OpenJoin) => void
  message: (join: OpenJoin, message: Messages['toWindow']) => void
  payload: (join: OpenJoin, payload: string) => void
  updated: (join: OpenJoin, fromRoom: boolean) => void
  ended: (join: OpenJoin, reason: JoinEnd, gone: boolean) => void
  waiting: (on: boolean) => void
  unreachable: (on: boolean) => void
}

const HELD_OPEN: JoinEnd[] = ['unmount', 'alone']

function classify(reason: string | undefined): JoinEnd {
  return reason === 'Forbidden' ? 'refused' : reason === CUT_REASON ? 'cut' : reason === UNAPPLIED_REASON ? 'unapplied' : 'closed'
}

export function openJoin(text: string, gen: number, baseURL: string, on: JoinHandlers, issued?: Issued, pairs?: () => Iterable<string>): OpenJoin {
  const hash = text.lastIndexOf('#')
  const name = roomName({ site: location.host, iri: text.slice(0, hash), field: text.slice(hash + 1), gen })
  const opened = open(text, name, baseURL, issued, pairs)
  const provider = opened.provider
  const doc = provider.document
  let timers: ReturnType<typeof setTimeout>[] = []
  let unreachable = false

  const join: OpenJoin = {
    text,
    gen,
    name,
    sessionId: provider.sessionId,
    doc,
    provider: provider as unknown as Join['provider'],
    ended: false,
    synced: false,
    own: ownChanges(doc, origin => origin === provider),
    hold: opened.hold,
    end,
  }

  function disarm() {
    timers.forEach(clearTimeout)
    timers = []
    on.waiting(false)
    unreachable && on.unreachable(unreachable = false)
  }

  function arm() {
    if (join.ended || join.synced || timers.length || provider.configuration.websocketProvider.status !== WebSocketStatus.Connected) {
      return
    }
    on.waiting(true)
    timers = [
      setTimeout(() => provider.isAuthenticated ? provider.forceSync() : provider.authenticate(), JOIN_MS),
      setTimeout(() => on.unreachable(unreachable = true), 2 * JOIN_MS),
    ]
  }

  const onStatus = ({ status }: { status: WebSocketStatus }) => status === WebSocketStatus.Connected ? arm() : disarm()
  const onSynced = () => {
    if (join.ended || join.synced) {
      return
    }
    join.synced = true
    disarm()
    on.synced(join)
  }
  const onStateless = ({ payload }: { payload: string }) => {
    const message = decodeMessage('toWindow', payload)
    message ? on.message(join, message) : on.payload(join, payload)
  }
  const onUpdate = (_: Uint8Array, origin: unknown) => join.ended || on.updated(join, origin === provider)
  const onClose = ({ event }: { event?: { reason?: string } }) => end(classify(event?.reason), event?.reason === GONE_REASON)
  const onRefused = ({ reason }: { reason?: string }) => end(reason === REDIS_REASON || reason === TRY_AGAIN_REASON ? 'closed' : reason === UNAPPLIED_REASON ? 'unapplied' : 'refused')
  const onDestroy = () => end('unmount')
  const offDisconnect = onSocket(baseURL, 'disconnect', () => end('drop'))

  function answerQuietly({ payload }: { payload: string }) {
    const message = decodeMessage('toWindow', payload)
    message?.type === 'lock' && provider.sendStateless(encodeMessage('fromWindow', { type: 'locked', opId: message.opId, sv: Y.encodeStateVector(doc), seen: Y.encodeSnapshot(Y.snapshot(doc)) }))
    message || on.payload(join, payload)
  }

  function end(reason: JoinEnd, gone = false) {
    if (join.ended) {
      return
    }
    join.ended = true
    disarm()
    offDisconnect()
    doc.off('update', onUpdate)
    provider.off('synced', onSynced)
    provider.off('stateless', onStateless)
    provider.off('close', onClose)
    provider.off('authenticationFailed', onRefused)
    provider.off('status', onStatus)
    provider.off('destroy', onDestroy)
    const atOnce = !HELD_OPEN.includes(reason)
    atOnce || provider.on('stateless', answerQuietly)
    opened.release(atOnce)
    on.ended(join, reason, gone)
  }

  provider.on('synced', onSynced)
  provider.on('stateless', onStateless)
  provider.on('close', onClose)
  provider.on('authenticationFailed', onRefused)
  provider.on('status', onStatus)
  provider.on('destroy', onDestroy)
  doc.on('update', onUpdate)
  provider.synced ? onSynced() : arm()
  return join
}

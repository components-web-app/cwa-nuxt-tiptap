// Runs a publish, delete or restore through the owner of each text of its component this tab has co-edited: starts it over the text's room when the tab holds it synced, or as a plain request when it doesn't, goes on only at `go`, says once the action is done whether it worked, as a plain request when the room's join has ended since, and holds a room the action locked until the owner unlocks it.
import { decodeMessage, encodeMessage } from './protocol'
import type { Messages, Operation } from './protocol'
import { OP_ROUTE, routeUnder } from './shared-text'
import { genOf, holdSynced, knownTexts } from './socket'

export const GO_MS = 15_000

export type Action
  = | { name: 'add', iri: string, targetIri: string }
    | { name: 'publish', iri: string, targetIri: string, at?: string }
    | { name: 'delete', iri: string, targetIri: string, recoverable: boolean }
    | { name: 'restore', iri: string, targetIri: string, from: 'trash' | 'history' }

export interface Room {
  ended: () => boolean
  send: (message: Messages['fromWindow']) => void
  heard: (listener: (message: Messages['toWindow']) => void) => () => void
}

export interface Target { iri: string, field: string, gen: number, room?: Room, release?: () => void }

export type OpBody = Extract<Messages['fromWindow'], { type: 'start' | 'done' }>
export interface OpRequest { iri: string, field: string, gen: number, body: OpBody }
export type OpAnswer = { go: true } | { done: true } | { fail: string }

export interface WrapperDeps {
  targets: (action: Action) => Target[]
  post: (request: OpRequest, signal: AbortSignal) => Promise<OpAnswer>
  newId: () => string
}

export class ActionRefused extends Error {}

interface Started { done: (ok: boolean) => Promise<unknown> }

function passesThrough(action: Action) {
  return action.name === 'add' || (action.name === 'delete' && action.recoverable) || (action.name === 'restore' && action.from === 'trash')
}

function operationOf(action: Exclude<Action, { name: 'add' }>): Operation {
  return { kind: action.name, iri: action.iri, targetIri: action.targetIri, ...(action.name === 'publish' && action.at && { at: action.at }) }
}

export function createActionWrapper({ targets, post, newId }: WrapperDeps) {
  function untilUnlocked(room: Room, opId: string, send: () => void) {
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        stop()
        resolve()
      }
      const stop = room.heard(message => 'opId' in message && message.opId === opId && (message.type === 'unlock' || message.type === 'fail') && finish())
      const timer = setTimeout(finish, GO_MS)
      send()
    })
  }

  function doneOver(target: Target, opId: string) {
    return (ok: boolean) => post({ iri: target.iri, field: target.field, gen: target.gen, body: { type: 'done', opId, ok } }, new AbortController().signal).catch(() => {})
  }

  function overRoom(target: Target, room: Room, op: Operation) {
    const opId = newId()
    const asRequest = doneOver(target, opId)
    let locked = false
    return new Promise<Started>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer)
        stop()
      }
      const stop = room.heard((message) => {
        if (!('opId' in message) || message.opId !== opId) {
          return
        }
        locked ||= message.type === 'lock'
        if (message.type === 'go') {
          finish()
          const send = (ok: boolean) => () => room.send({ type: 'done', opId, ok })
          resolve({ done: ok => room.ended() ? asRequest(ok) : locked ? untilUnlocked(room, opId, send(ok)) : Promise.resolve(send(ok)()) })
        }
        else if (message.type === 'fail') {
          finish()
          reject(new ActionRefused(message.reason))
        }
      })
      const timer = setTimeout(() => {
        finish()
        room.send({ type: 'done', opId, ok: false })
        reject(new ActionRefused('timeout'))
      }, GO_MS)
      room.send({ type: 'start', opId, op })
    })
  }

  async function overRequest({ iri, field, gen }: Target, op: Operation): Promise<Started> {
    const opId = newId()
    const asking = new AbortController()
    const timer = setTimeout(() => asking.abort(), GO_MS)
    const answer = await post({ iri, field, gen, body: { type: 'start', opId, op } }, asking.signal).catch(() => ({ fail: 'unanswered' }) as OpAnswer).finally(() => clearTimeout(timer))
    if (!('go' in answer)) {
      throw new ActionRefused('fail' in answer ? answer.fail : 'refused')
    }
    return { done: doneOver({ iri, field, gen }, opId) }
  }

  return async function wrapped(action: Action, next: () => Promise<unknown>) {
    if (passesThrough(action)) {
      return next()
    }
    const op = operationOf(action as Exclude<Action, { name: 'add' }>)
    const chosen = targets(action)
    const letGo = () => chosen.forEach(target => target.release?.())
    const started = await Promise.allSettled(chosen.map(target => target.room ? overRoom(target, target.room, op) : overRequest(target, op)))
    const went = started.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const failed = started.find(result => result.status === 'rejected')
    if (failed) {
      Promise.all(went.map(one => one.done(false))).finally(letGo)
      throw failed.reason
    }
    let ok = false
    try {
      const result = await next()
      ok = true
      return result
    }
    finally {
      Promise.all(went.map(one => one.done(ok))).finally(letGo)
    }
  }
}

const iriOf = (text: string) => text.slice(0, text.lastIndexOf('#'))
const fieldOf = (text: string) => text.slice(text.lastIndexOf('#') + 1)

interface RoomProvider {
  sendStateless: (payload: string) => void
  on: ((event: 'stateless', listener: (event: { payload: string }) => void) => unknown) & ((event: 'destroy', listener: () => void) => unknown)
  off: (event: 'stateless', listener: (event: { payload: string }) => void) => unknown
}

function roomOver(provider: RoomProvider): Room {
  let ended = false
  provider.on('destroy', () => {
    ended = true
  })
  return {
    ended: () => ended,
    send: message => provider.sendStateless(encodeMessage('fromWindow', message)),
    heard(listener) {
      const onStateless = ({ payload }: { payload: string }) => {
        const message = decodeMessage('toWindow', payload)
        message && listener(message)
      }
      provider.on('stateless', onStateless)
      return () => provider.off('stateless', onStateless)
    },
  }
}

export function tabTargets(published: (iri: string) => string | undefined) {
  return (action: Action): Target[] => {
    const named = new Set([action.iri, action.targetIri, published(action.iri), published(action.targetIri)])
    return knownTexts().filter(text => named.has(iriOf(text))).map((text) => {
      const synced = holdSynced(text)
      return { iri: iriOf(text), field: fieldOf(text), gen: genOf(text), ...(synced && { room: roomOver(synced.provider), release: () => synced.release() }) }
    })
  }
}

export function opUrl(baseURL: string) {
  return routeUnder(baseURL, OP_ROUTE)
}

export function postOver(baseURL: string) {
  return async (request: OpRequest, signal: AbortSignal): Promise<OpAnswer> => {
    const response = await fetch(opUrl(baseURL), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...request, body: JSON.parse(encodeMessage('fromWindow', request.body)) }),
      signal,
    })
    return response.ok ? await response.json() as OpAnswer : { fail: String(response.status) }
  }
}

let made = 0

export function wrapperFor(published: (iri: string) => string | undefined, baseURL: string) {
  return createActionWrapper({
    targets: tabTargets(published),
    post: postOver(baseURL),
    newId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-wrap-${++made}`,
  })
}

// Drives operations on an owner site: what the op channel carried, windows that answer a lock as the browser does, time passing with some Redis messages held, and an admin's request that starts an operation and finishes it once told to go.
import * as Y from 'yjs'
import { decodeMessage } from '../../src/runtime/co-editing/protocol'
import type { Messages, Operation } from '../../src/runtime/co-editing/protocol'
import { LIVE, SITE } from './owner-site'
import type { OwnerSite, Window } from './owner-site'
import type { HeldMessage } from './fake-redis'

export const OP = `${SITE}:op:${LIVE}#html`
export const DRAFT = `${LIVE}-draft-1`

type Op = Messages['op']

export function heardOn(site: OwnerSite) {
  const heard: Op[] = []
  const client = site.redis.client(`test:op:${Math.random()}`)
  client.on('message', (_channel, message) => {
    const decoded = decodeMessage('op', message)
    decoded && heard.push(decoded)
  })
  client.subscribe(OP)
  return Object.assign(heard, { of: <T extends Op['type']>(type: T) => heard.filter((message): message is Extract<Op, { type: T }> => message.type === type) })
}

export function answersLocks(window: Window) {
  window.heard = message => message.type === 'lock' && queueMicrotask(() => window.send({ type: 'locked', opId: message.opId, sv: Y.encodeStateVector(window.doc), seen: Y.encodeSnapshot(Y.snapshot(window.doc)) }))
  return window
}

export async function passing(site: OwnerSite, ms: number, held: (message: HeldMessage) => boolean) {
  for (let at = 0; at < ms; at += 100) {
    site.redis.messages.deliver(message => !held(message))
    await site.advance(100)
  }
  site.redis.messages.deliver(message => !held(message))
  await site.settle()
}

export async function startOp(site: OwnerSite, at: string, op: Operation, opId = 'op-1', cookie = 'admin') {
  const request = await site.request(at, cookie)
  request.send({ type: 'start', opId, op })
  await site.settle()
  return { ...request, opId, told: (type: Messages['toWindow']['type']) => request.inbox.filter(message => message.type === type) }
}

export async function untilGo(site: OwnerSite, request: { inbox: Messages['toWindow'][] }, within = 5000) {
  for (let waited = 0; waited < within && !request.inbox.some(({ type }) => type === 'go' || type === 'fail'); waited += 100) {
    await site.advance(100)
  }
  return request.inbox.find(({ type }) => type === 'go' || type === 'fail')?.type
}

export async function runOp(site: OwnerSite, at: string, op: Operation, change: () => void = () => {}, { opId = 'op-1', ok = true, cookie = 'admin' } = {}) {
  const request = await startOp(site, at, op, opId, cookie)
  const answer = await untilGo(site, request)
  if (answer === 'go') {
    change()
    request.send({ type: 'done', opId, ok })
  }
  await site.advance(1000)
  return { ...request, answer }
}

export const restore = (iri = LIVE): Operation => ({ kind: 'restore', iri: LIVE, targetIri: iri })
export const publish = (): Operation => ({ kind: 'publish', iri: LIVE, targetIri: DRAFT })
export const deleteDraft = (): Operation => ({ kind: 'delete', iri: LIVE, targetIri: DRAFT })

// A stand-in for co-editing's useTextSession, as contracts.ts gives it to the editor: rooms by name, joins on fresh copies that sync with their room, each under the editor ID the test gives or a random one, input held from each build until a hello the test can time or give as the editor is built, a step the test gives run as each build is made, and the lock, conflict and notices driven by the test.
import { ref, shallowRef, watch } from 'vue'
import { vi } from 'vitest'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { createDocument, getSchema } from '@tiptap/core'
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { parseOptions, textExtensions } from '../../src/runtime/tiptap/extensions'
import type { Conflict, Join, JoinEnd, TextSession, TextSessionDeps } from '../../src/runtime/co-editing/contracts'

export const FRAGMENT = 'default'
const schema = getSchema(textExtensions(true))

export interface FakeJoin extends Join {
  provider: Join['provider'] & { awareness: Awareness }
  sent: string[]
  endedBy?: JoinEnd
}

export interface Unlock {
  edit?: (room: Y.Doc) => void
  replay?: boolean
  notice?: string
  conflict?: (join: FakeJoin, copy: Y.Doc) => Conflict
}

export interface FakeSession {
  deps: TextSessionDeps
  session: TextSession
  joins: FakeJoin[]
  builds: { join: FakeJoin, focus: boolean }[]
  current: () => FakeJoin | undefined
  lock: () => void
  unlock: (options?: Unlock) => void
  drop: () => void
  refuse: () => void
}

const rooms = new Map<string, Y.Doc>()
const seeds: Record<string, string | null | undefined> = {}
const sessions: FakeSession[] = []
const timing = { joinMs: 0, helloMs: undefined as undefined | number, beforeBuild: undefined as undefined | (() => void), afterBuild: undefined as undefined | (() => void) }
const ELSEWHERE = Symbol('elsewhere')
const clientIds: number[] = []

function roomOf(name: string) {
  let room = rooms.get(name)
  if (!room) {
    const made = new Y.Doc()
    prosemirrorToYXmlFragment(createDocument(seeds[name] ?? '', schema, parseOptions), made.getXmlFragment(FRAGMENT))
    rooms.set(name, made)
    room = made
  }
  return room
}

function textOf(doc: Y.Doc) {
  const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FRAGMENT), schema)
  return node.textBetween(0, node.content.size, '\n\n')
}

function typeInto(room: Y.Doc, text: string, at = 0) {
  room.transact(() => ((room.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(at, text), ELSEWHERE)
}

function replaceRoom(room: Y.Doc, html: string) {
  room.transact(() => {
    const fragment = room.getXmlFragment(FRAGMENT)
    fragment.delete(0, fragment.length)
    prosemirrorToYXmlFragment(createDocument(html, schema, parseOptions), fragment)
  }, ELSEWHERE)
}

function startSession(deps: TextSessionDeps): TextSession {
  const joined = shallowRef<FakeJoin>()
  let connected = false
  let stop: (() => void) | undefined

  function join() {
    const name = deps.name()
    const room = roomOf(name)
    const doc = new Y.Doc()
    const remote = Symbol('room')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(room), remote)
    clientIds.length && (doc.clientID = clientIds.shift()!)
    const toRoom = (update: Uint8Array, origin: unknown) => origin !== remote && Y.applyUpdate(room, update, doc)
    const fromRoom = (update: Uint8Array, origin: unknown) => origin !== doc && Y.applyUpdate(doc, update, remote)
    doc.on('update', toRoom)
    room.on('update', fromRoom)
    const sent: string[] = []
    const made: FakeJoin = {
      name,
      sessionId: `session-${fake.joins.length + 1}`,
      doc,
      provider: { sendStateless: payload => sent.push(payload), awareness: new Awareness(doc), on: () => {}, off: () => {} },
      sent,
      ended: false,
      end(reason) {
        if (made.ended) {
          return
        }
        made.ended = true
        made.endedBy = reason
        doc.off('update', toRoom)
        room.off('update', fromRoom)
        joined.value === made && (joined.value = undefined)
      },
    }
    fake.joins.push(made)
    const build = () => {
      if (made.ended || !connected) {
        return
      }
      timing.beforeBuild?.()
      const focus = deps.ports.focused()
      fake.builds.push({ join: made, focus })
      joined.value = made
      deps.build(made, focus)
      timing.afterBuild?.()
      timing.helloMs === undefined || greet(made, timing.helloMs)
    }
    timing.joinMs ? setTimeout(build, timing.joinMs) : queueMicrotask(build)
  }

  function greet(made: FakeJoin, ms: number) {
    deps.ports.lockInput()
    setTimeout(() => deps.ports.unlockInput(!made.ended), ms)
  }

  const session: TextSession = {
    joined,
    locked: ref(false),
    awaiting: ref(false),
    conflict: shallowRef(),
    keeping: ref(false),
    notice: ref(),
    refused: ref(false),
    gone: ref(false),
    unreachable: ref(false),
    ladder: ref(),
    connect: vi.fn(() => {
      if (session.refused.value) {
        session.refused.value = false
        deps.alone() || join()
      }
      if (connected) {
        return
      }
      connected = true
      stop = watch(() => [deps.name(), deps.alone()] as const, ([, alone]) => {
        fake.joins.at(-1)?.end(alone ? 'alone' : 'closed')
        alone || join()
      }, { immediate: true })
    }),
    disconnect: vi.fn(() => {
      connected = false
      stop?.()
      fake.joins.forEach(made => made.end('unmount'))
    }),
    keepMine: vi.fn(async () => {}),
    useTheirs: vi.fn(),
    copy: vi.fn(async () => {}),
    flush: vi.fn(async () => false as const),
  }

  const fake: FakeSession = {
    deps,
    session,
    joins: [],
    builds: [],
    current: () => joined.value,
    lock() {
      deps.ports.lockInput()
      session.locked.value = true
    },
    unlock({ edit, replay = true, notice, conflict } = {}) {
      const on = joined.value
      const copy = new Y.Doc()
      on && Y.applyUpdate(copy, Y.encodeStateAsUpdate(on.doc))
      on && edit?.(roomOf(on.name))
      session.locked.value = false
      deps.ports.clearUndo()
      const shown = on && conflict?.(on, copy)
      shown && (session.conflict.value = shown)
      deps.ports.unlockInput(replay && !shown)
      session.notice.value = notice
    },
    drop() {
      joined.value?.end('drop')
      join()
    },
    refuse() {
      joined.value?.end('refused')
      session.refused.value = true
    },
  }
  sessions.push(fake)
  return session
}

export const editorSessions = {
  useTextSession: startSession,
  seeds,
  timing,
  clientIds,
  all: () => sessions,
  last: () => sessions.at(-1)!,
  open: () => sessions.flatMap(fake => fake.joins.filter(made => !made.ended).map(made => made.name)),
  text: (name: string) => textOf(roomOf(name)),
  textOf,
  typeElsewhere: (name: string, text: string, at?: number) => typeInto(roomOf(name), text, at),
  replace: (html: string) => (room: Y.Doc) => replaceRoom(room, html),
  reset() {
    sessions.splice(0).forEach(fake => fake.session.disconnect())
    rooms.forEach(room => room.destroy())
    rooms.clear()
    Object.keys(seeds).forEach(name => delete seeds[name])
    timing.joinMs = 0
    timing.helloMs = undefined
    timing.beforeBuild = undefined
    timing.afterBuild = undefined
    clientIds.splice(0)
  },
}

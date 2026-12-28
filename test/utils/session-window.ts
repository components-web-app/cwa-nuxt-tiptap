// One window's text session over the fake server, as the person signed in on its tab or nobody the tab knows, the page's requests for editor IDs answered by it, with a recording saver, a stand-in editor whose ports lock input and hold keys as the real one does, and typing into whichever doc the editor was last built on.
import { vi } from 'vitest'
import { ref } from 'vue'
import * as Y from 'yjs'
import { useTextSession } from '../../src/runtime/co-editing/text-session'
import type { Join, TextSession } from '../../src/runtime/co-editing/contracts'
import { issuingFetch } from './session-server'
import type { FakeProvider } from './session-server'
import { peer } from './y-peers'

export const LIVE = '/component/1'
export const TEXT = `${LIVE}#html`
export const HOST = 'site.test'
export const ANN = '/_/users/ann'
export const BOB = '/_/users/bob'
export const room = (gen = 0, text = TEXT) => `${HOST}${text}@${gen}`

export const textOf = (doc: Y.Doc) => peer(0, Y.encodeStateAsUpdate(doc)).text()

export function typeInto(doc: Y.Doc, words: string, at = 0) {
  ;((doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(at, words)
}

export function stubPage() {
  vi.stubGlobal('location', { host: HOST, protocol: 'https:' })
  vi.stubGlobal('fetch', issuingFetch)
}

export async function sessionWindow({ text = TEXT, alone = false, connect = true, user = ANN as string | null } = {}) {
  const name = ref(text)
  const isAlone = ref(alone)
  const calls: unknown[][] = []
  const builds: { join: Join, focus: boolean }[] = []
  const copied: string[] = []
  const keys: string[] = []
  const input = { locked: false }
  const conflicts: { keepMine: () => unknown, loadNew: () => void, value?: unknown }[] = []
  const retries: (() => unknown)[] = []
  const saver = {
    pending: () => calls.push(['pending']),
    saving: () => calls.push(['saving']),
    saved: (resource?: unknown) => calls.push(resource ? ['saved', resource] : ['saved']),
    failed: (message: string, retry?: () => unknown) => {
      retry && retries.push(retry)
      calls.push(retry ? ['failed', message, 'retry'] : ['failed', message])
    },
    conflict: (change: { keepMine: () => unknown, loadNew: () => void, value?: unknown }) => {
      conflicts.push(change)
      calls.push(['conflict', change.value])
    },
    resolved: () => calls.push(['resolved']),
    remoteChange: ref(undefined),
  }
  const ports = {
    lockInput: vi.fn(() => {
      input.locked = true
    }),
    heldText: vi.fn((copy: Y.Doc) => {
      keys.forEach(key => typeInto(copy, key))
      return textOf(copy)
    }),
    unlockInput: vi.fn((replay: boolean) => {
      input.locked = false
      const pressed = keys.splice(0)
      replay && pressed.forEach(key => typeInto(built()!.join.doc, key))
    }),
    clearUndo: vi.fn(),
    focused: () => false,
  }
  const built = () => builds.at(-1)
  const session: TextSession = useTextSession({
    name: () => name.value,
    user: () => user ?? undefined,
    alone: () => isAlone.value,
    baseURL: '/',
    saver: () => saver as never,
    ports,
    build: (join, focus) => {
      builds.push({ join, focus })
    },
    textOf,
    copy: (words) => {
      copied.push(words)
    },
  })
  connect && session.connect()
  await vi.advanceTimersByTimeAsync(0)
  const provider = () => (session.joined.value as unknown as { provider: FakeProvider } | undefined)?.provider
  return {
    session,
    name,
    alone: isAlone,
    calls,
    builds,
    copied,
    conflicts,
    retries,
    ports,
    input,
    keys,
    doc: () => built()!.join.doc,
    join: () => session.joined.value!,
    provider: () => provider()!,
    text: () => textOf(built()!.join.doc),
    type(words: string, at = 0) {
      input.locked ? keys.push(words) : typeInto(built()!.join.doc, words, at)
    },
    async settle(ms = 0) {
      await vi.advanceTimersByTimeAsync(ms)
    },
  }
}

export type SessionWindow = Awaited<ReturnType<typeof sessionWindow>>

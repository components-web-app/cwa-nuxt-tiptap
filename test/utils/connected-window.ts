// One window's connection to a room of the fake relay, with a recording saver, the real server saves and a stand-in editor, for specs of what a window does as operations run.
import { vi } from 'vitest'
import type * as Y from 'yjs'
import { ref } from 'vue'
import { useConnection } from '../../src/runtime/co-editing/connection'
import type { Shared } from '../../src/runtime/co-editing/connection'
import { serverSavesFor } from '../../src/runtime/co-editing/server-saves'
import { FIELD, textOf } from './fake-relay'
import type { FakeProvider } from './fake-relay'

export const LIVE = '/component/1'
export const DRAFT = '/component/1-draft'
export const TEXT = `${LIVE}#html`
export const DRAFT_TEXT = `${DRAFT}#html`
export const room = (epoch: number, text = TEXT) => `${text}@${epoch}`
export const siteRoom = (epoch: number, text = TEXT) => `${location.host}${room(epoch, text)}`

export function typeInto(doc: Y.Doc, words: string, at = 0) {
  const paragraph = doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
  ;(paragraph.get(0) as Y.XmlText).insert(at, words)
}

export function deleteIn(doc: Y.Doc, at: number, length: number) {
  const paragraph = doc.getXmlFragment(FIELD).get(0) as Y.XmlElement
  ;(paragraph.get(0) as Y.XmlText).delete(at, length)
}

export async function connected({ text = TEXT, handoff = false, focus = false } = {}) {
  const page = ref(text)
  const calls: unknown[][] = []
  const builds: Shared[] = []
  const copied: string[] = []
  const keysMade: { stop: () => void }[] = []
  const saver = {
    pending: () => calls.push(['pending']),
    saving: () => calls.push(['saving']),
    saved: () => calls.push(['saved']),
    failed: (message: string) => calls.push(['failed', message]),
    conflict: (options: { value?: unknown }) => calls.push(['conflict', options.value]),
    resolved: () => calls.push(['resolved']),
  }
  const saves = serverSavesFor({ iri: () => page.value.replace(/#.*/, ''), saver: () => saver, provider: () => (connection.shared.value ?? connection.answering.value)?.provider, stored: () => undefined, store: () => {}, reopen: () => connection.retry() })
  const connection = useConnection({
    name: () => page.value,
    baseURL: '/',
    saver: () => saver,
    saves,
    holdKeys: () => {
      const keys = { stop: vi.fn() }
      keysMade.push(keys)
      return keys
    },
    focused: () => false,
    build: (shared) => {
      builds.push(shared)
    },
    textOf,
    handoff: () => handoff,
    copy: (words) => {
      copied.push(words)
    },
  })
  connection.connect(focus)
  await vi.advanceTimersByTimeAsync(0)
  const doc = () => connection.shared.value!.doc
  const provider = () => connection.shared.value!.provider as unknown as FakeProvider
  return {
    connection,
    saves,
    page,
    calls,
    builds,
    copied,
    keysMade,
    doc,
    provider,
    text: () => textOf(doc()),
    type: (words: string, at = 0) => typeInto(doc(), words, at),
    async settle(ms = 0) {
      await vi.advanceTimersByTimeAsync(ms)
    },
  }
}

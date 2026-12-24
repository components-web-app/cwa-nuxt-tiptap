// Holds a field's shared text open while it is co-edited, until a save still in flight is answered or fails unanswered, and for a retry asked after, answering it with the save or false: hears its provider and the server's view of the text's records, notes typing here and in other windows, reads whether the text is held or waits or took this window's typing out, and builds the editor once the text and that view arrive.
import { ref, shallowRef, watch } from 'vue'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import { askAboutReplaced } from './replaced'
import { FLUSH_MS } from './server-saves'
import type { ConflictSaver, Writer } from './replaced'
import { FORBIDDEN } from './shared-text'
import { holdSharedText } from './socket'
import { heldFor, holdEnds, readRecords } from './records'
import type { HoldReason, RecordsView } from './records'

export type Shared = { doc: Y.Doc, provider: HocuspocusProvider }

const views = new WeakMap<HocuspocusProvider, RecordsView>()
const heard = new WeakSet<HocuspocusProvider>()

function holdText(name: string, baseURL: string) {
  const hold = holdSharedText(name, baseURL)
  const { provider } = hold
  if (!heard.has(provider)) {
    heard.add(provider)
    provider.on('stateless', ({ payload }: { payload: string }) => {
      const view = payload.startsWith('{"records"') && readRecords(payload)
      view && views.set(provider, view)
    })
  }
  return hold
}

export interface ConnectionDeps<Keys extends { stop: () => void }> {
  name: () => string
  baseURL: string
  saver: () => ConflictSaver & Pick<CwaFieldSaver, 'failed'>
  saves: { heard: (payload: string) => boolean, typed: () => void, tookTheirs: () => void, typedElsewhere: () => void, flush: (on: { sendStateless: (payload: string) => void }) => Promise<unknown>, busy: () => boolean, waiting: () => boolean, stopWaiting: () => void, unanswered: () => void, storedMoved: () => void }
  writer: { writerOf: (id: string) => Writer | undefined, lastWrite: () => unknown }
  holdKeys: () => Keys
  bound: () => boolean
  build: (shared: Shared, focus: boolean, keys: Keys | undefined) => void
}

export function useConnection<Keys extends { stop: () => void }>({ name, baseURL, saver, saves, writer, holdKeys, bound, build }: ConnectionDeps<Keys>) {
  type Held = Shared & { quiet: () => void, release: () => void }
  const shared = shallowRef<Held>()
  const answering = shallowRef<Held>()
  const refused = ref(false)
  const waiting = ref(false)
  const held = ref<HoldReason>()
  const takenOut = ref(false)
  const records = shallowRef<RecordsView>()
  let keys: Keys | undefined
  let answered = () => {}

  function letGo() {
    answered()
    answered = () => {}
  }

  function disconnect() {
    keys?.stop()
    keys = undefined
    const current = shared.value
    shared.value = undefined
    held.value = undefined
    takenOut.value = false
    if (!current || refused.value || !saves.busy()) {
      saves.stopWaiting()
      current?.release()
      return
    }
    current.quiet()
    waitOn(current)
  }

  function waitOn(current: Held) {
    letGo()
    answering.value = current
    const timer = setTimeout(() => {
      saves.unanswered()
      saves.stopWaiting()
      letGo()
    }, FLUSH_MS)
    answered = () => {
      clearTimeout(timer)
      answering.value === current && (answering.value = undefined)
      current.release()
    }
  }

  function retry<T>() {
    return new Promise<T | false>((resolve) => {
      const { provider, release } = holdText(name(), baseURL)
      let asked = false
      const flush = () => {
        provider.off('synced', flush)
        asked = true
        saves.flush(provider).then(answer => resolve(answer as T | false))
      }
      const onStateless = ({ payload }: { payload: string }) => saves.heard(payload) && answering.value === current && !saves.waiting() && letGo()
      const current: Held = {
        doc: provider.document,
        provider,
        quiet: () => {},
        release() {
          provider.off('synced', flush)
          provider.off('stateless', onStateless)
          release()
          asked || resolve(false)
        },
      }
      provider.on('stateless', onStateless)
      waitOn(current)
      provider.synced ? flush() : provider.on('synced', flush)
    })
  }

  function connect(focus: boolean) {
    disconnect()
    keys = focus ? holdKeys() : undefined
    const { provider, release } = holdText(name(), baseURL)
    letGo()
    const doc = provider.document
    let viewed = false
    const onStateless = ({ payload }: { payload: string }) => {
      if (payload.startsWith('{"records"')) {
        const view = readRecords(payload)
        view && shared.value === current && heardView(view)
        return
      }
      if (payload === '{"takenOut":true}') {
        shared.value === current && (takenOut.value = true)
        return
      }
      saves.heard(payload) && answering.value === current && !saves.waiting() && letGo()
    }
    const onFailed = () => {
      refused.value = true
      saver().failed('You can no longer edit this text. Sign in again to go on.')
    }
    const onClose = ({ event }: { event?: { code?: number, reason?: string } }) => (event?.code === FORBIDDEN || event?.reason === 'Forbidden') && onFailed()
    const answer = (id: string, keeps: boolean) => {
      provider.sendStateless(JSON.stringify(keeps ? { keep: id } : { theirs: id, client: doc.clientID }))
      keeps || saves.tookTheirs()
    }
    const asked = askAboutReplaced(() => viewed ? records.value : undefined, doc.clientID, saver(), answer, writer.writerOf, on => waiting.value = on)
    const stopWriter = watch(writer.lastWrite, () => asked.check())
    let holdTimer: ReturnType<typeof setTimeout> | undefined
    const onHold = () => {
      clearTimeout(holdTimer)
      if (shared.value !== current) {
        return
      }
      held.value = viewed ? heldFor(records.value) : undefined
      const ends = viewed ? holdEnds(records.value) : Infinity
      Number.isFinite(ends) && (holdTimer = setTimeout(onHold, ends - Date.now()))
    }
    function heardView(view: RecordsView) {
      const before = records.value
      records.value = view
      const first = !viewed
      viewed = true
      onHold()
      asked.check()
      ;(first || view.stored !== before?.stored) && view.stored && saves.storedMoved()
      view.typed.some(window => window !== doc.clientID) && saves.typedElsewhere()
      first && onSynced()
    }
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      origin !== provider && (takenOut.value = false)
      origin !== provider && saves.typed()
    }
    let quiet = false
    const current: Held = {
      doc,
      provider,
      quiet() {
        if (quiet) {
          return
        }
        quiet = true
        provider.off('authenticationFailed', onFailed)
        provider.off('close', onClose)
        provider.off('synced', onSynced)
        doc.off('update', onUpdate)
        clearTimeout(holdTimer)
        asked.stop()
        stopWriter()
      },
      release() {
        current.quiet()
        provider.off('stateless', onStateless)
        release()
      },
    }
    function onSynced() {
      if (shared.value === current && provider.synced && viewed && !bound()) {
        build(current, focus, keys)
        keys = undefined
      }
    }
    shared.value = current
    onHold()
    provider.on('stateless', onStateless)
    provider.on('authenticationFailed', onFailed)
    provider.on('close', onClose)
    provider.on('synced', onSynced)
    doc.on('update', onUpdate)
    const seen = views.get(provider)
    seen ? heardView(seen) : provider.synced && onSynced()
  }

  return { shared, answering, refused, waiting, held, takenOut, records, connect, disconnect, retry }
}

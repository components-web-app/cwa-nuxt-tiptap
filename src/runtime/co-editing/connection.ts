// Holds a field's shared text open while it is co-edited: hears its provider, and builds the editor once the text arrives.
import { ref, shallowRef, watch } from 'vue'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import { holdKeys } from '../tiptap/held-keys'
import { askAboutReplaced } from './replaced'
import type { ConflictSaver, Writer } from './replaced'
import { FORBIDDEN } from './shared-text'
import { holdSharedText } from './socket'

export type Shared = { doc: Y.Doc, provider: HocuspocusProvider }
export type HeldKeys = ReturnType<typeof holdKeys>

export interface ConnectionDeps {
  name: () => string
  baseURL: string
  saver: () => ConflictSaver & Pick<CwaFieldSaver, 'failed'>
  saves: { heard: (payload: string) => void, typed: () => void, stopWaiting: () => void }
  writer: { writerOf: (id: string) => Writer | undefined, lastWrite: () => unknown }
  focusTaken: () => boolean
  bound: () => boolean
  build: (shared: Shared, focus: boolean, keys: HeldKeys | undefined) => void
}

export function useConnection({ name, baseURL, saver, saves, writer, focusTaken, bound, build }: ConnectionDeps) {
  const shared = shallowRef<Shared & { release: () => void }>()
  const refused = ref(false)
  let keys: HeldKeys | undefined

  function disconnect() {
    keys?.stop()
    keys = undefined
    saves.stopWaiting()
    shared.value?.release()
    shared.value = undefined
  }

  function connect(focus: boolean) {
    disconnect()
    keys = focus ? holdKeys(() => !focusTaken()) : undefined
    const { provider, release } = holdSharedText(name(), baseURL)
    const doc = provider.document
    const onStateless = ({ payload }: { payload: string }) => saves.heard(payload)
    const onFailed = () => {
      refused.value = true
      saver().failed('You can no longer edit this text. Sign in again to go on.')
    }
    const onClose = ({ event }: { event?: { code?: number } }) => event?.code === FORBIDDEN && onFailed()
    const asked = askAboutReplaced(doc, saver(), id => provider.sendStateless(JSON.stringify({ keep: id })), writer.writerOf)
    const stopWriter = watch(writer.lastWrite, () => asked.check())
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      origin !== provider && saves.typed()
    }
    const current: Shared & { release: () => void } = {
      doc,
      provider,
      release() {
        provider.off('stateless', onStateless)
        provider.off('authenticationFailed', onFailed)
        provider.off('close', onClose)
        provider.off('synced', onSynced)
        doc.off('update', onUpdate)
        asked.stop()
        stopWriter()
        release()
      },
    }
    function onSynced() {
      if (shared.value === current && !bound()) {
        build(current, focus, keys)
        keys = undefined
      }
    }
    shared.value = current
    provider.on('stateless', onStateless)
    provider.on('authenticationFailed', onFailed)
    provider.on('close', onClose)
    provider.on('synced', onSynced)
    doc.on('update', onUpdate)
    provider.synced && onSynced()
  }

  return { shared, refused, connect, disconnect }
}

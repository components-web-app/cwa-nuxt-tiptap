// Hears the site's server report each save of a shared text, stores each saved resource in the page unless the page holds a newer version or a draft of it, and asks it to save, opening the text again when this tab no longer holds it.
import { ref } from 'vue'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'

type CwaResource = NonNullable<Parameters<CwaFieldSaver['saved']>[0]>

export const FLUSH_MS = 10_000

export interface ServerSavesDeps {
  iri: () => string
  saver: () => Pick<CwaFieldSaver, 'pending' | 'saving' | 'saved' | 'failed'>
  provider: () => { sendStateless: (payload: string) => void } | undefined
  stored: (iri: string) => CwaResource | undefined
  store: (resource: CwaResource) => void
  draftOf: (iri: string) => string | undefined
  reopen: () => void
}

const versionOf = (resource: CwaResource | undefined) => (resource?._metadata as { version?: number } | undefined)?.version ?? -1

export function serverSavesFor({ iri, saver, provider, stored, store, draftOf, reopen }: ServerSavesDeps) {
  const savedTo = ref<string>()
  let unsaved = false
  let flying = false
  const failing = ref(false)
  let flushed: ((resource: CwaResource | false) => void) | undefined

  function askToSave() {
    const held = provider()
    held ? held.sendStateless('flush') : reopen()
  }

  function pageCopyOver(answer: CwaResource) {
    const at = answer['@id']
    const draft = draftOf(at)
    if (draft && draft !== at && !answer.draftResource) {
      return stored(draft)
    }
    const held = stored(at)
    return held && versionOf(held) > versionOf(answer) ? held : undefined
  }

  function heard(payload: string) {
    const message = JSON.parse(payload) as { saving?: boolean, saved?: CwaResource, failed?: number }
    if (message.saving) {
      flying = true
      saver().saving()
    }
    else if (message.saved) {
      flying = unsaved = failing.value = false
      const held = pageCopyOver(message.saved)
      const resource = held ?? message.saved
      held || store(resource)
      savedTo.value = resource['@id'] === iri() ? undefined : resource['@id']
      saver().saved(resource)
      flushed?.(resource)
      return true
    }
    else if (message.failed !== undefined) {
      flying = false
      failing.value = true
      saver().failed(`The site's server could not save this text (${message.failed})`, askToSave)
      flushed?.(false)
      return true
    }
    return false
  }

  function typed() {
    if (!unsaved) {
      unsaved = true
      saver().pending()
    }
  }

  function flush(): Promise<CwaResource | false> {
    if (!provider()) {
      return Promise.resolve(stored(iri()) ?? false)
    }
    return new Promise<CwaResource | false>((resolve) => {
      const timer = setTimeout(() => settle(false), FLUSH_MS)
      function settle(resource: CwaResource | false) {
        clearTimeout(timer)
        flushed = undefined
        resolve(resource)
      }
      flushed = settle
      askToSave()
    })
  }

  return {
    savedTo,
    failing,
    heard,
    typed,
    flush,
    busy: () => unsaved || flying || !!flushed,
    stopWaiting: () => flushed?.(false),
  }
}

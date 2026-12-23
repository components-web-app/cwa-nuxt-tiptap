// Hears the site's server report each save of a shared text, and asks it to save.
import { ref } from 'vue'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'

type CwaResource = NonNullable<Parameters<CwaFieldSaver['saved']>[0]>

export const FLUSH_MS = 10_000

export interface ServerSavesDeps {
  iri: () => string
  saver: () => Pick<CwaFieldSaver, 'pending' | 'saving' | 'saved' | 'failed'>
  provider: () => { sendStateless: (payload: string) => void } | undefined
  stored: () => CwaResource | undefined
}

export function serverSavesFor({ iri, saver, provider, stored }: ServerSavesDeps) {
  const savedTo = ref<string>()
  let unsaved = false
  let flying = false
  let flushed: ((resource: CwaResource | false) => void) | undefined

  function askToSave() {
    provider()?.sendStateless('flush')
  }

  function heard(payload: string) {
    const message = JSON.parse(payload) as { saving?: boolean, saved?: CwaResource, failed?: number }
    if (message.saving) {
      flying = true
      saver().saving()
    }
    else if (message.saved) {
      flying = unsaved = false
      savedTo.value = message.saved['@id'] === iri() ? undefined : message.saved['@id']
      saver().saved(message.saved)
      flushed?.(message.saved)
      return true
    }
    else if (message.failed !== undefined) {
      flying = false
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
      return Promise.resolve(stored() ?? false)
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
    heard,
    typed,
    flush,
    busy: () => unsaved || flying || !!flushed,
    stopWaiting: () => flushed?.(false),
  }
}

// Hears the site's server report each save of a shared text, stores each saved resource in the page unless the page holds a newer version or a draft of it, fails a save the server never answered, and asks it to save, waiting for the answer to that ask, answering a Retry with the save or false and joining one still asking, and opening the text again when this tab no longer holds it.
import { ref } from 'vue'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'

type CwaResource = NonNullable<Parameters<CwaFieldSaver['saved']>[0]>

export const FLUSH_MS = 10_000
const UNCONFIRMED = 'This text\'s save could not be confirmed.'

export interface ServerSavesDeps {
  iri: () => string
  saver: () => Pick<CwaFieldSaver, 'pending' | 'saving' | 'saved' | 'failed'>
  provider: () => { sendStateless: (payload: string) => void } | undefined
  stored: (iri: string) => CwaResource | undefined
  store: (resource: CwaResource) => void
  draftOf: (iri: string) => string | undefined
  reopen: () => Promise<CwaResource | false>
}

const versionOf = (resource: CwaResource | undefined) => (resource?._metadata as { version?: number } | undefined)?.version ?? -1

export function serverSavesFor({ iri, saver, provider, stored, store, draftOf, reopen }: ServerSavesDeps) {
  const savedTo = ref<string>()
  let unsaved = false
  let othersUnsaved = false
  const flying = ref(false)
  const failing = ref(false)
  const flushes = new Map<string, (resource: CwaResource | false) => void>()
  let flushCount = 0
  let asking: Promise<CwaResource | false> | undefined

  function askToSave() {
    asking ??= (provider() ? flush() : reopen()).then((answer) => {
      asking = undefined
      return answer
    })
    return asking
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

  function took(saved: CwaResource) {
    flying.value = unsaved = othersUnsaved = failing.value = false
    const held = pageCopyOver(saved)
    const resource = held ?? saved
    held || store(resource)
    savedTo.value = resource['@id'] === iri() ? undefined : resource['@id']
    saver().saved(resource)
    return resource
  }

  function heard(payload: string) {
    const message = JSON.parse(payload) as { saving?: boolean, saved?: CwaResource, failed?: number, flushed?: string }
    if (message.flushed !== undefined) {
      const settle = flushes.get(message.flushed)
      settle?.(message.saved ? took(message.saved) : false)
      return !!settle
    }
    if (message.saving) {
      flying.value = true
      saver().saving()
    }
    else if (message.saved) {
      took(message.saved)
      return true
    }
    else if (message.failed !== undefined) {
      flying.value = false
      failing.value = true
      saver().failed(`The site's server could not save this text (${message.failed})`, askToSave)
      return true
    }
    return false
  }

  function busy() {
    return unsaved || flying.value || !!flushes.size
  }

  function unanswered() {
    if (busy()) {
      flying.value = false
      failing.value = true
      saver().failed(UNCONFIRMED, askToSave)
    }
  }

  function typed() {
    if (!unsaved) {
      unsaved = true
      saver().pending()
    }
  }

  function typedElsewhere() {
    if (!unsaved && !othersUnsaved) {
      othersUnsaved = true
      saver().pending()
    }
  }

  function flush(on = provider()): Promise<CwaResource | false> {
    if (!on) {
      return Promise.resolve(stored(iri()) ?? false)
    }
    return new Promise<CwaResource | false>((resolve) => {
      const id = `${Date.now().toString(36)}-${++flushCount}`
      const timer = setTimeout(() => settle(false), FLUSH_MS)
      function settle(resource: CwaResource | false) {
        clearTimeout(timer)
        flushes.delete(id)
        resolve(resource)
      }
      flushes.set(id, settle)
      on.sendStateless(JSON.stringify({ flush: id }))
    })
  }

  return {
    savedTo,
    failing,
    heard,
    typed,
    typedElsewhere,
    flush,
    unanswered,
    busy,
    saving: () => flying.value,
    waiting: () => !!flushes.size,
    stopWaiting: () => [...flushes.values()].forEach(settle => settle(false)),
  }
}

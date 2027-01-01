// Hears the site's server report each save of a text into the field's saver, fails a save it never answered after 15 s with a Retry, marks the text pending at the first typing since a save, clears a failure the field showed, still pending if typing waits or saving if a save is out, and asks the server to save now, on the join or the next one, answering with the save or false after 10 s.
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { CwaResource } from './contracts'

export const FLUSH_MS = 10_000
export const SAVING_MS = 15_000
const UNCONFIRMED = 'This text\'s save could not be confirmed.'

export interface ServerSavesDeps {
  saver: () => Pick<CwaFieldSaver, 'pending' | 'saving' | 'saved' | 'failed'>
  provider: () => { sendStateless: (payload: string) => void } | undefined
  reach: () => () => void
}

type Report = { saving?: boolean, saved?: CwaResource, failed?: number, flushed?: string }

function read(payload: string): Report | undefined {
  try {
    const report = JSON.parse(payload) as unknown
    return typeof report === 'object' && report !== null ? report as Report : undefined
  }
  catch {
    return undefined
  }
}

export function serverSaves({ saver, provider, reach }: ServerSavesDeps) {
  let unsaved = false
  let othersUnsaved = false
  let flying = false
  const flushes = new Map<string, (resource: CwaResource | false) => void>()
  const unsent = new Set<string>()
  let flushCount = 0
  let savingTimer: ReturnType<typeof setTimeout> | undefined
  let asking: Promise<CwaResource | false> | undefined

  function landed() {
    clearTimeout(savingTimer)
    flying = false
  }

  function askToSave() {
    asking ??= flush().finally(() => asking = undefined)
    return asking
  }

  function took(saved: CwaResource) {
    landed()
    unsaved = othersUnsaved = false
    saver().saved(saved)
    return saved
  }

  function unanswered() {
    if (unsaved || flying || flushes.size) {
      landed()
      saver().failed(UNCONFIRMED, askToSave)
    }
  }

  function send(id: string) {
    const on = provider()
    on ? on.sendStateless(JSON.stringify({ flush: id })) : unsent.add(id)
  }

  function flush(): Promise<CwaResource | false> {
    return new Promise((resolve) => {
      const id = `${Date.now().toString(36)}-${++flushCount}`
      const timer = setTimeout(() => settle(false), FLUSH_MS)
      const done = reach()
      function settle(resource: CwaResource | false) {
        clearTimeout(timer)
        done()
        flushes.delete(id)
        unsent.delete(id)
        resolve(resource)
      }
      flushes.set(id, settle)
      send(id)
    })
  }

  return {
    heard(payload: string) {
      const report = read(payload)
      if (!report) {
        return false
      }
      if (report.flushed !== undefined) {
        const settle = flushes.get(report.flushed)
        settle?.(report.saved ? took(report.saved) : false)
        return !!settle
      }
      if (report.saving) {
        clearTimeout(savingTimer)
        flying = true
        saver().saving()
        savingTimer = setTimeout(unanswered, SAVING_MS)
        return true
      }
      if (report.saved) {
        took(report.saved)
        return true
      }
      if (report.failed !== undefined) {
        landed()
        saver().failed(`The site's server could not save this text (${report.failed})`, askToSave)
        return true
      }
      return false
    },
    typed() {
      if (!unsaved) {
        unsaved = true
        saver().pending()
      }
    },
    typedElsewhere() {
      if (!unsaved && !othersUnsaved) {
        othersUnsaved = true
        saver().pending()
      }
    },
    tookTheirs() {
      unsaved = false
      othersUnsaved || flying || flushes.size || saver().saved()
    },
    cleared() {
      if (unsaved || othersUnsaved) {
        saver().pending()
      }
      else if (flying) {
        saver().saving()
      }
      else {
        saver().saved()
      }
    },
    joined() {
      const waiting = [...unsent]
      unsent.clear()
      waiting.forEach(send)
    },
    flush,
    busy: () => unsaved || flying || flushes.size > 0,
    waiting: () => flushes.size > 0,
    unanswered,
    stop() {
      clearTimeout(savingTimer)
      ;[...flushes.values()].forEach(settle => settle(false))
    },
  }
}

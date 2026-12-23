// Tells when a shared text still holds a draft the page no longer has, as the server's view of it names, as just after "Permanently delete draft", asks the site's server to read it again until it does not, and clears the failure it showed meanwhile.
import { computed, onScopeDispose, watch } from 'vue'
import type { RecordsView } from './records'

export const BEHIND_MS = 5_000
export const BEHIND_MESSAGE = 'This text couldn\'t be brought up to date.'

type Html = string | null | undefined

export interface BehindDeps {
  draft: () => RecordsView['draft']
  published: () => string
  draftOf: () => string | undefined
  pageHtml: () => Html
  holds: (iri: string) => boolean
  holdsCurrent: () => boolean
  saving: () => boolean
  refresh: () => void
  failed: (message: string, retry: () => void) => void
  recovered: () => void
}

export function useBehind({ draft: named, published, draftOf, pageHtml, holds, holdsCurrent, saving, refresh, failed, recovered }: BehindDeps) {
  const held = new Set<string>()

  watch(() => [published(), draftOf()] as const, ([of, draft]) => {
    draft && draft !== of && held.add(`${of} ${draft}`)
  }, { immediate: true })

  const behind = computed(() => {
    const draft = named()
    if (!draft || holds(draft.iri) || draft.htmls.includes(pageHtml() ?? '')) {
      return false
    }
    return held.has(`${published()} ${draft.iri}`) || (holdsCurrent() && !saving())
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  let shownFailed = false
  function stop() {
    clearTimeout(timer)
    timer = undefined
  }
  function failAfterWait() {
    timer = setTimeout(() => {
      shownFailed = true
      failed(BEHIND_MESSAGE, retry)
    }, BEHIND_MS)
  }
  function retry() {
    stop()
    if (behind.value) {
      refresh()
      failAfterWait()
    }
  }

  watch(behind, (on) => {
    stop()
    if (!on && shownFailed) {
      shownFailed = false
      recovered()
    }
    if (on) {
      refresh()
      timer = setTimeout(retry, BEHIND_MS)
    }
  }, { immediate: true })

  onScopeDispose(stop)

  return behind
}

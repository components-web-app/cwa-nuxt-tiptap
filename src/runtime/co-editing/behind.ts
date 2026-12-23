// Tells when a shared text still holds a draft the page no longer has, as just after "Permanently delete draft", and asks the site's server to read it again until it does not.
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import type * as Y from 'yjs'
import { STORED, storedDraft } from './stored'

export const BEHIND_MS = 5_000
export const BEHIND_MESSAGE = 'This text couldn\'t be brought up to date.'

type Html = string | null | undefined

export interface BehindDeps {
  doc: () => Y.Doc | undefined
  published: () => string
  draftOf: () => string | undefined
  pageHtml: () => Html
  holdsCurrent: () => boolean
  saving: () => boolean
  refresh: () => void
  failed: (message: string, retry: () => void) => void
}

export function useBehind({ doc, published, draftOf, pageHtml, holdsCurrent, saving, refresh, failed }: BehindDeps) {
  const named = shallowRef<ReturnType<typeof storedDraft>>()
  const held = new Set<string>()
  const seen = () => {
    const current = doc()
    named.value = current && storedDraft(current)
  }

  watch(() => [published(), draftOf()] as const, ([of, draft]) => {
    draft && draft !== of && held.add(`${of} ${draft}`)
  }, { immediate: true })

  watch(doc, (now, before) => {
    before?.getMap(STORED).unobserve(seen)
    now?.getMap(STORED).observe(seen)
    seen()
  }, { immediate: true })

  const behind = computed(() => {
    const draft = named.value
    if (!draft || draft.iri === draftOf() || draft.htmls.includes(pageHtml() ?? '')) {
      return false
    }
    return held.has(`${published()} ${draft.iri}`) || (holdsCurrent() && !saving())
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    clearTimeout(timer)
    timer = undefined
  }
  function failAfterWait() {
    timer = setTimeout(() => failed(BEHIND_MESSAGE, retry), BEHIND_MS)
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
    if (on) {
      refresh()
      timer = setTimeout(retry, BEHIND_MS)
    }
  }, { immediate: true })

  onScopeDispose(() => {
    stop()
    doc()?.getMap(STORED).unobserve(seen)
  })

  return behind
}

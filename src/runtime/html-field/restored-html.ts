// Tells when a field's HTML is an earlier version that was just restored, even when an older save lands over it soon after.
import { shallowRef, watch } from 'vue'
import type { Ref } from 'vue'

type Html = string | null | undefined

export type RestoredHtml = Ref<{ html: Html, at: number } | undefined>

const ARRIVAL_MS = 1000
export const RECENT_MS = 10_000

export function useRestoredHtml({ model, readOnly }: { model: Ref<Html>, readOnly: Ref<boolean> }): RestoredHtml {
  const restored: RestoredHtml = shallowRef()
  let before = model.value
  let viewed: Html
  let left = -Infinity
  watch([model, readOnly], ([html, viewing], [, wasViewing]) => {
    if (viewing) {
      viewed = html
      return
    }
    const at = Date.now()
    wasViewing && (left = at)
    if (html === before) {
      return
    }
    if (html === viewed && at - left < ARRIVAL_MS) {
      restored.value = { html, at }
    }
    else if (restored.value && at - restored.value.at >= RECENT_MS) {
      restored.value = undefined
    }
    before = html
  })
  return restored
}

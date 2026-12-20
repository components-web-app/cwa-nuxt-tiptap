// Tells when a field's HTML is an earlier version that was just restored, until the HTML changes again.
import { shallowRef, watch } from 'vue'
import type { Ref } from 'vue'

type Html = string | null | undefined

export type RestoredHtml = Ref<{ html: Html, at: number } | undefined>

const ARRIVAL_MS = 1000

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
    restored.value = html === viewed && at - left < ARRIVAL_MS ? { html, at } : undefined
    before = html
  })
  return restored
}

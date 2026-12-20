// The model of a resource's HTML field, when its editor is disabled, and when the editor is ready.
import { computed, nextTick, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { useRestoredHtml } from './restored-html'
import type { RestoredHtml } from './restored-html'
import { useCwaResourceModel, useCwa } from '#imports'

export interface CwaHtmlFieldState {
  resourceModel: ReturnType<typeof useCwaResourceModel<string>> & { restored: RestoredHtml }
  disableEditor: ComputedRef<boolean>
  editorReady: Ref<boolean>
}

export const useCwaHtmlField = (iriRef: Ref<string>, field = 'html'): CwaHtmlFieldState => {
  const $cwa = useCwa()
  const stack = $cwa.admin.resourceStackManager
  const publishedOf = new Map<string, string>()

  // A draft and its live version count as one component, also just after the draft is published or deleted.
  function componentOf(iri: string | undefined) {
    if (!iri) {
      return iri
    }
    const published = $cwa.resources.findPublishedComponentIri(iri).value
    published && publishedOf.set(iri, published)
    return published ?? publishedOf.get(iri) ?? iri
  }

  const model = useCwaResourceModel<string>(iriRef, field)
  const resourceModel = { ...model, restored: useRestoredHtml(model) }
  const disableEditor = computed(() => {
    const current = stack.currentIri.value
    const sameComponent = componentOf(current) === componentOf(iriRef.value)
    return !$cwa.admin.isEditing || model.readOnly.value || (current !== iriRef.value && (stack.forcePublishedVersion.value === true || !sameComponent))
  })

  // instantly update focus when the UI sze changes
  watch([disableEditor, resourceModel.model], async () => {
    await nextTick()
    $cwa.admin.resourceStackManager.redrawFocus()
  }, {
    flush: 'post',
  })

  // The read-only HTML stays on screen until the editor has rendered.
  const editorReady = ref(false)
  watch(() => $cwa.admin.isEditing && !model.readOnly.value, (editing) => {
    editing || (editorReady.value = false)
  })

  return {
    resourceModel,
    disableEditor,
    editorReady,
  }
}

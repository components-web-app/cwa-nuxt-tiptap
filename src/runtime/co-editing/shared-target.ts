// Chooses the shared text a field's editor co-edits, and when the editor edits alone instead.
import { computed, ref, watch } from 'vue'
import { sharedTextName } from './shared-text'

interface Found { readonly value: string | undefined }

export interface SharedTargetDeps {
  iri: () => string
  field: () => string
  forcedLive: () => boolean
  resources: {
    isNewResource: (iri: string) => boolean
    findPublishedComponentIri: (iri: string) => Found
    findDraftComponentIri: (iri: string) => Found
  }
}

export function useSharedTarget({ iri, field, forcedLive, resources }: SharedTargetDeps) {
  const hasDraft = computed(() => (resources.findDraftComponentIri(iri()).value ?? iri()) !== iri())
  const choseLive = ref(false)
  watch(() => [forcedLive(), hasDraft.value] as const, ([forced, draft], before) => {
    choseLive.value = forced && draft && !before?.[0]
  }, { immediate: true })

  const publishedOf = new Map<string, string>()
  function publishedIri(of: string) {
    const published = resources.findPublishedComponentIri(of).value
    published && publishedOf.set(of, published)
    return published ?? publishedOf.get(of) ?? of
  }

  return {
    publishedIri,
    alone: computed(() => resources.isNewResource(iri()) || choseLive.value),
    name: computed(() => sharedTextName(publishedIri(iri()), field())),
  }
}

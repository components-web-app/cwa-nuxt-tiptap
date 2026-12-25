// Chooses the shared text a field's editor co-edits, the one of the version it edits, and when the editor edits alone instead.
import { computed } from 'vue'
import { sharedTextName } from './shared-text'

export interface SharedTargetDeps {
  iri: () => string
  field: () => string
  resources: { isNewResource: (iri: string) => boolean }
}

export function useSharedTarget({ iri, field, resources }: SharedTargetDeps) {
  return {
    alone: computed(() => resources.isNewResource(iri())),
    name: computed(() => sharedTextName(iri(), field())),
  }
}

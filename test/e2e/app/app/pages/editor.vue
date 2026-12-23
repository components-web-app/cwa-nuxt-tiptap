<template>
  <ClientOnly>
    <LazyCwaTipTapEditor
      :model="model"
      :iri="iri"
      field="html"
      :disabled="deselected"
    />
    <button @click="deselected = !deselected">
      {{ deselected ? 'Select' : 'Deselect' }}
    </button>
    <button
      v-if="version === 'Draft'"
      :disabled="!!busy"
      @click="publish"
    >
      Publish now
    </button>
    <button
      v-if="version === 'Draft'"
      :disabled="!!busy"
      @click="deleteDraft"
    >
      Permanently delete draft
    </button>
    <p data-testid="version">
      {{ version }}
    </p>
    <p
      v-if="states"
      data-testid="field-state"
    >
      {{ fieldState }}
    </p>
    <LazyCwaTipTapEditor
      v-if="$route.query.two !== undefined"
      :model="resourceModel"
      :iri="iri"
      field="html"
      :disabled="false"
    />
    <p data-testid="stored">
      {{ stored }}
    </p>
  </ClientOnly>
</template>

<script setup lang="ts">
import { holdSharedText } from '../../../../../src/runtime/co-editing/socket'
import { sharedTextName } from '../../../../../src/runtime/co-editing/shared-text'

type Item = Record<string, any>
const route = useRoute()
const text = String(route.query.text ?? '1')
const iri = ref(`/_api/component/html_contents/${text}`)
const resource = ref<Item>()
const stored = computed(() => resource.value?.html)
const version = computed(() => resource.value && (resource.value['@id'] === iri.value ? 'Live' : 'Draft'))
const deselected = ref(false)
const busy = ref<false | 'publishing' | 'deleting'>(false)
const $cwa = useCwa()
const states = route.query.states !== undefined
const pageResource = $cwa.resources.getResource.bind($cwa.resources)
const fieldStates = () => states ? (pageResource(iri.value).value as { fieldStates?: Record<string, { status?: string, error?: { message?: string } }> } | undefined)?.fieldStates : undefined
const fieldState = computed(() => [fieldStates()?.html?.status, fieldStates()?.html?.error?.message].filter(Boolean).join(': '))
$cwa.resources.getResource = () => computed(() => resource.value && { data: resource.value, fieldStates: fieldStates() }) as any
const { resourceModel } = useCwaHtmlField(iri, 'html')
const model = { ...resourceModel, busy }
const baseURL = useRuntimeConfig().app.baseURL
const LD = { 'accept': 'application/ld+json', 'content-type': 'application/merge-patch+json' }

async function read() {
  resource.value = await $fetch<Item>(`/fake${iri.value}`, { headers: LD })
  states && $cwa.resourcesManager.storeResource({ resource: resource.value as any })
}

function flushed(provider: ReturnType<typeof holdSharedText>['provider']) {
  return new Promise<void>((resolve) => {
    const id = `page-${Date.now().toString(36)}`
    const heard = ({ payload }: { payload: string }) => payload.includes(`"flushed":"${id}"`) && done()
    const timer = setTimeout(() => done(), 10_000)
    function done() {
      clearTimeout(timer)
      provider.off('stateless', heard)
      resolve()
    }
    provider.on('stateless', heard)
    provider.sendStateless(JSON.stringify({ flush: id }))
  })
}

async function settled(reason: 'publishing' | 'deleting', change: (draft: Item) => Promise<unknown>) {
  busy.value = reason
  const { provider, release } = holdSharedText(sharedTextName(iri.value, 'html'), baseURL)
  try {
    await flushed(provider)
    const draft = await $fetch<Item>(`/fake${iri.value}`, { headers: LD })
    draft['@id'] !== iri.value && await change(draft)
  }
  finally {
    release()
    busy.value = false
  }
}

const versioned = (draft: Item) => ({ ...LD, 'if-match': `"${draft._metadata.version}"` })
const publish = () => settled('publishing', draft => $fetch(`/fake${draft['@id']}`, { method: 'PATCH', body: { publishedAt: 'now' }, headers: versioned(draft) }))
const deleteDraft = () => settled('deleting', draft => $fetch(`/fake${draft['@id']}`, { method: 'DELETE', headers: versioned(draft) }))

onMounted(() => {
  read()
  const events = new EventSource('/fake/events')
  events.onmessage = (event) => {
    const { resource: changed, text: of } = JSON.parse(event.data)
    of === text && (changed ? resource.value = changed : read())
  }
  onBeforeUnmount(() => events.close())
})
</script>

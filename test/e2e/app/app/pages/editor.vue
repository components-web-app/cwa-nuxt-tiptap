<template>
  <ClientOnly>
    <LazyCwaTipTapEditor
      :model="resourceModel"
      :iri="iri"
      field="html"
      :disabled="deselected"
    />
    <button
      v-if="$route.query.states !== undefined"
      id="deselect"
      @click="deselected = !deselected"
    >
      {{ deselected ? 'Select' : 'Deselect' }}
    </button>
    <p
      v-if="$route.query.states !== undefined"
      id="field-state"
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
    <p id="stored">
      {{ stored }}
    </p>
  </ClientOnly>
</template>

<script setup lang="ts">
const iri = ref('/_api/component/html_contents/1')
const resource = ref<Record<string, any>>()
const stored = computed(() => resource.value?.html)
const deselected = ref(false)
const $cwa = useCwa()
const states = useRoute().query.states !== undefined
const pageResource = $cwa.resources.getResource.bind($cwa.resources)
const fieldStates = () => states ? (pageResource(iri.value).value as { fieldStates?: Record<string, { status?: string, error?: { message?: string } }> } | undefined)?.fieldStates : undefined
const fieldState = computed(() => [fieldStates()?.html?.status, fieldStates()?.html?.error?.message].filter(Boolean).join(': '))
$cwa.resources.getResource = () => computed(() => resource.value && { data: resource.value, fieldStates: fieldStates() }) as any
const { resourceModel } = useCwaHtmlField(iri, 'html')

async function read() {
  resource.value = await $fetch<Record<string, any>>('/fake/_api/component/html_contents/1', { headers: { accept: 'application/ld+json' } })
  states && $cwa.resourcesManager.storeResource({ resource: resource.value as any })
}
onMounted(() => {
  read()
  const events = new EventSource('/fake/events')
  events.onmessage = (event) => {
    const { resource: changed } = JSON.parse(event.data)
    changed ? resource.value = changed : read()
  }
  onBeforeUnmount(() => events.close())
})
</script>

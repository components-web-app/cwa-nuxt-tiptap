<template>
  <ClientOnly>
    <LazyCwaTipTapEditor
      :model="resourceModel"
      :iri="iri"
      field="html"
      :disabled="false"
    />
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
useCwa().resources.getResource = () => computed(() => resource.value && { data: resource.value }) as any
const { resourceModel } = useCwaHtmlField(iri, 'html')

async function read() {
  resource.value = await $fetch<Record<string, any>>('/fake/_api/component/html_contents/1', { headers: { accept: 'application/ld+json' } })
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

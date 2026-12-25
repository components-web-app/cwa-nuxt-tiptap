<template>
  <article>
    <CwaHtmlField
      v-if="resource"
      :iri="iri"
      field="html"
    />
  </article>
</template>

<script setup lang="ts">
const iri = `/_api/component/html_contents/${useRoute().query.text ?? '1'}`
const { data: resource } = await useFetch<Record<string, any>>(`/fake${iri}`, { headers: { accept: 'application/ld+json' } })
useCwa().resources.getResource = () => computed(() => resource.value && { data: resource.value }) as any
</script>

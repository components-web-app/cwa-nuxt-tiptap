<template>
  <div>
    <CwaHtmlField
      iri="/component/html_contents/1"
      field="intro"
      prose-class="prose"
      :config="{ h1: false, orderedList: true }"
    />
    <LazyCwaTipTapEditor
      v-if="$cwa.admin.isEditing"
      :model="resourceModel"
      :iri="iri"
      field="title"
      :disabled="disableEditor"
      no-menu
    />
  </div>
</template>

<script setup lang="ts">
useCwa().resources.getResource = () => computed(() => ({ data: { intro: '<p>Sent by the server</p>' } })) as any

const iri = ref('/component/html_contents/1')
const { resourceModel, disableEditor } = useCwaHtmlField(iri, 'title')
</script>

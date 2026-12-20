<!-- A resource's HTML: as visitors see it, and in an editor for an admin in edit mode. Other attributes go to the editor. -->
<template>
  <HtmlEditor
    v-if="$cwa.admin.isEditing && !viewing"
    v-bind="$attrs"
    :model="resourceModel"
    :iri="iri"
    :field="field"
    :disabled="disableEditor"
    data-placeholder="Add some text"
    :class="{ 'cwa-html-field-empty': disableEditor && !html }"
    :hidden="!editorReady"
    :editor-classes="proseClass"
    @ready="editorReady = true"
  />
  <div
    v-if="!$cwa.admin.isEditing || !editorReady"
    ref="container"
    v-cwa-html="html"
    :class="proseClass"
  />
</template>

<script setup lang="ts">
import { computed, inject, ref, toRef } from 'vue'
import { HtmlEditor } from './editor'
import { useCwaHtmlField } from './useCwaHtmlField'
import { useCwa, useCwaHtmlContent } from '#imports'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{ iri: string, field?: string, proseClass?: string }>(), { field: 'html', proseClass: undefined })
const $cwa = useCwa()
const transformHtml = inject<(html: string) => string>('transformHtml', html => html)
const html = computed(() => transformHtml($cwa.resources.getResource(props.iri).value?.data?.[props.field] ?? ''))
const container = ref<HTMLElement | null>(null)
const { vCwaHtml } = useCwaHtmlContent(container, html)
const { resourceModel, disableEditor, editorReady } = useCwaHtmlField(toRef(props, 'iri'), props.field)
const viewing = resourceModel.readOnly
</script>

<style>
.cwa-html-field-empty {
  color: inherit;
  opacity: 0.5;
}
.cwa-html-field-empty::before {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}
</style>

// The editor <CwaHtmlField> loads, only once an admin starts editing.
import { defineAsyncComponent } from 'vue'

export const HtmlEditor = defineAsyncComponent(() => import('../tiptap/CwaTipTapEditor.vue'))

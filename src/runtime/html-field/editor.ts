// The editor <CwaHtmlField> loads, only once an admin starts editing.
import { defineAsyncComponent } from 'vue'

export const HtmlEditor = defineAsyncComponent(() => import('../editor/CwaTipTapEditor.vue'))

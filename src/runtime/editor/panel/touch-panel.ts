// Shows the text panel in the manager bar on a touch screen, while the text, editable, or a field in the panel has focus.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ShallowRef } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import type { EditorButtons } from '../buttons'
import TextPanel from './TextPanel.vue'
import { useCwaManagerPanel, useCwaScreen } from '#imports'

const PANEL = 'data-cwa-tiptap-panel'

function inPanel(element: Element) {
  return !!element.closest(`[${PANEL}]`) || !!element.closest('[role="group"]')?.querySelector(`[${PANEL}]`)
}

export function useTouchPanel(editor: ShallowRef<Editor | undefined>, options: { text: () => HTMLElement | undefined, enabled: () => boolean, editable: () => boolean, config: () => EditorButtons | undefined }) {
  const { touch } = useCwaScreen()
  const shown = ref(false)
  useCwaManagerPanel(shown, {
    title: 'Text',
    component: TextPanel,
    props: () => ({ editor: editor.value, config: options.config() }),
  })

  function open() {
    if (touch.value && options.enabled() && editor.value?.isEditable) {
      shown.value = true
    }
  }

  function closeUnlessFocused() {
    shown.value && setTimeout(() => {
      const active = document.activeElement
      if (!active || !(options.text()?.contains(active) || inPanel(active))) {
        shown.value = false
      }
    })
  }

  onMounted(() => document.addEventListener('focusout', closeUnlessFocused))
  onBeforeUnmount(() => document.removeEventListener('focusout', closeUnlessFocused))
  watch(editor, made => made?.isEditable ? closeUnlessFocused() : shown.value = false)
  watch(touch, isTouch => isTouch || (shown.value = false))
  watch(options.editable, editable => editable || (shown.value = false))

  return { touch, open }
}

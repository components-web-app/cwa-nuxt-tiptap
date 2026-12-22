// Opens a popover under a menu button to set or remove one mark on the selected text, and gives the editor focus back when it closes.
import type { ChainedCommands, Editor } from '@tiptap/core'
import { ref, watch } from 'vue'

export interface MarkCommands<Shown, Applied> {
  read: (attributes: Record<string, any>) => Shown
  set: (chain: ChainedCommands, value: Applied) => ChainedCommands
  unset: (chain: ChainedCommands) => ChainedCommands
}

export function useMarkPopover<Shown, Applied>(editor: () => Editor | undefined, mark: string, { read, set, unset }: MarkCommands<Shown, Applied>) {
  const at = ref<{ x: number, y: number }>()
  const open = ref(false)
  const attributes = ref(read({}))

  function show(event: MouseEvent) {
    const current = editor()
    if (!current) return
    attributes.value = read(current.getAttributes(mark))
    const { left, bottom } = (event.currentTarget as HTMLElement).getBoundingClientRect()
    at.value = { x: left, y: bottom }
    open.value = true
  }

  function onMark() {
    return editor()?.chain().focus().extendMarkRange(mark)
  }

  watch(open, (isOpen) => {
    !isOpen && editor()?.commands.focus()
  })

  return {
    at,
    open,
    attributes,
    show,
    apply: (value: Applied) => {
      const chain = onMark()
      chain && set(chain, value).run()
    },
    remove: () => {
      const chain = onMark()
      chain && unset(chain).run()
    },
  }
}

// Opens a popover under a menu button to set or remove one mark on the selected text, and gives the editor focus back when it closes.
import type { ChainedCommands, Editor } from '@tiptap/core'
import { ref, watch } from 'vue'
import type { Ref } from 'vue'

export interface MarkCommands<Shown, Applied> {
  read: (attributes: Record<string, any>) => Shown
  set: (chain: ChainedCommands, value: Applied) => ChainedCommands
  unset: (chain: ChainedCommands) => ChainedCommands
}

export interface MarkPopover<Shown, Applied> {
  at: Ref<{ x: number, y: number } | undefined>
  open: Ref<boolean>
  attributes: Ref<Shown>
  show: (event: MouseEvent) => void
  apply: (value: Applied) => void
  remove: () => void
}

export function useMarkPopover<Shown, Applied>(editor: () => Editor | undefined, mark: string, { read, set, unset }: MarkCommands<Shown, Applied>): MarkPopover<Shown, Applied> {
  const at = ref<{ x: number, y: number }>()
  const open = ref(false)
  const attributes = ref(read({})) as Ref<Shown>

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

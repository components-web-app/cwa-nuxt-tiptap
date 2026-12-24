// Refuses what this window types, its undo and redo and its caret keys while its room is locked or moving, keeping its focus and caret, while changes from others still apply.
import { Extension } from '@tiptap/core'
import type { Editor } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { Plugin, PluginKey } from '@tiptap/pm/state'

const KEY = new PluginKey('cwaInputLock')
const UNDO = ['z', 'y']
const MOVES = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']
const READ_ONLY = 'aria-readonly'

export function inputLock(locked: () => boolean, shown = locked) {
  return Extension.create({
    name: 'cwaInputLock',
    priority: 10_000,
    addProseMirrorPlugins: () => [new Plugin({
      key: KEY,
      view(view) {
        const kept = new MutationObserver(() => shown() && !view.dom.hasAttribute(READ_ONLY) && view.dom.setAttribute(READ_ONLY, 'true'))
        kept.observe(view.dom, { attributes: true, attributeFilter: [READ_ONLY] })
        return { destroy: () => kept.disconnect() }
      },
      filterTransaction: transaction => !transaction.docChanged || !locked() || isChangeOrigin(transaction) || !!transaction.getMeta('preventUpdate'),
      props: {
        attributes: (): Record<string, string> => shown() ? { [READ_ONLY]: 'true' } : {},
        handleDOMEvents: {
          beforeinput: (_, event) => {
            locked() && event.preventDefault()
            return locked()
          },
        },
        handleKeyDown: (_, event) => locked() && (MOVES.includes(event.key) || ((event.metaKey || event.ctrlKey) && UNDO.includes(event.key.toLowerCase()))),
        handlePaste: () => locked(),
        handleDrop: () => locked(),
      },
    })],
  })
}

export function showLock(editor: Editor) {
  editor.isDestroyed || editor.view.dispatch(editor.state.tr.setMeta(KEY, true))
}

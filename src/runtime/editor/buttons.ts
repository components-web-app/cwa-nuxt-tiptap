// The formatting buttons of the menus and the touch panel: which of them show, what each does, and when it is on.
import type { ChainedCommands, Editor } from '@tiptap/core'

export const STYLES = ['h1', 'h2', 'bold', 'italic', 'underline', 'link', 'language', 'bulletList', 'orderedList', 'blockquote'] as const
export type EditorStyle = typeof STYLES[number]
export type EditorButtons = Partial<Record<EditorStyle, boolean>>

const OPT_IN: EditorStyle[] = ['orderedList', 'blockquote']

export function shows(style: EditorStyle, config?: EditorButtons) {
  return OPT_IN.includes(style) ? config?.[style] === true : config?.[style] !== false
}

export interface FormatButton {
  style: EditorStyle
  label: string
  run: (chain: ChainedCommands) => ChainedCommands
  isOn: (editor: Editor) => boolean
}

const H1: FormatButton = { style: 'h1', label: 'H1', run: chain => chain.toggleHeading({ level: 1 }), isOn: editor => editor.isActive('heading', { level: 1 }) }
const H2: FormatButton = { style: 'h2', label: 'H2', run: chain => chain.toggleHeading({ level: 2 }), isOn: editor => editor.isActive('heading', { level: 2 }) }
const BULLET_LIST: FormatButton = { style: 'bulletList', label: 'Bullet List', run: chain => chain.toggleBulletList(), isOn: editor => editor.isActive('bulletList') }
const ORDERED_LIST: FormatButton = { style: 'orderedList', label: 'Numbered List', run: chain => chain.toggleOrderedList(), isOn: editor => editor.isActive('orderedList') }
const BLOCKQUOTE: FormatButton = { style: 'blockquote', label: 'Blockquote', run: chain => chain.toggleBlockquote(), isOn: editor => editor.isActive('blockquote') }

export const MARKS: FormatButton[] = [
  { style: 'bold', label: 'Bold', run: chain => chain.toggleBold(), isOn: editor => editor.isActive('bold') },
  { style: 'italic', label: 'Italic', run: chain => chain.toggleItalic(), isOn: editor => editor.isActive('italic') },
  { style: 'underline', label: 'Underline', run: chain => chain.toggleUnderline(), isOn: editor => editor.isActive('underline') },
]
export const BLOCKS: FormatButton[] = [H1, H2, BULLET_LIST, ORDERED_LIST, BLOCKQUOTE]
export const SELECTION_MENU: FormatButton[] = [H1, H2, BLOCKQUOTE, ...MARKS]

export function shown(buttons: FormatButton[], config?: EditorButtons) {
  return buttons.filter(({ style }) => shows(style, config))
}

export function press(editor: Editor, button: FormatButton) {
  button.run(editor.chain().focus()).run()
}

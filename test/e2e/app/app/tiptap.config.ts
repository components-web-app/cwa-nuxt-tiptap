import { Extension } from '@tiptap/core'

export default defineCwaTipTapConfig({
  extensions: [Extension.create({ name: 'freshAppExtension' })],
  toStoredHtml: html => html,
})

import * as Y from 'yjs'
import configs from '#tiptap-server-config'
import { createTexts } from '../../../../../src/runtime/server/text/text'

const texts = createTexts(configs)

export default defineEventHandler(async (event) => {
  return (await readBody<string[]>(event)).map((html) => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, texts.seed(html))
    return texts.toHtml(doc)
  })
})

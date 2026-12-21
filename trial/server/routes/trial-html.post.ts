import * as Y from 'yjs'
import configs from '#cwa-tiptap-server-config'
import { createTexts } from '../../../src/runtime/server/text'

const texts = createTexts(configs)
export default defineEventHandler(async (event) => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, texts.seed(await readRawBody(event) ?? ''))
  return JSON.stringify(texts.toHtml(doc))
})

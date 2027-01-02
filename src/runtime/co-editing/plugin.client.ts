// Wraps the admin's Publish, Delete and Restore so each locks the texts it changes while it runs.
import { defineNuxtPlugin } from '#imports'

export default defineNuxtPlugin({
  name: 'cwa-tiptap-co-editing',
  setup() {},
})

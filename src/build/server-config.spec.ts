import { describe, expect, test } from 'vitest'
import { SERVER_CONFIG, VUE_IN_SERVER_CONFIG, refuseVueFiles } from './server-config'

const files: Record<string, string> = {
  [SERVER_CONFIG]: `\0virtual:${SERVER_CONFIG}`,
  './tiptap.config': '/site/app/tiptap.config.ts',
  './callout': '/site/app/callout.ts',
  './Callout.vue': '/site/app/Callout.vue',
  './Callout.vue?vue&type=style': '/site/app/Callout.vue?vue&type=style',
  './Mail.vue': '/site/server/Mail.vue',
}

function serverBuild() {
  const plugin = refuseVueFiles()
  const context = { resolve: async (source: string) => files[source] ? { id: files[source] } : null }
  return (source: string, importer?: string) => plugin.resolveId.handler.call(context, source, importer, {})
}

async function throughConfig(...chain: string[]) {
  const resolve = serverBuild()
  let importer = '/server/entry.ts'
  for (const source of [SERVER_CONFIG, ...chain]) {
    importer = (await resolve(source, importer))!.id
  }
  return { resolve, importer }
}

describe('the server build of a site\'s tiptap.config', () => {
  test('a Vue file it imports stops it with a message that says what to do', async () => {
    const { resolve, importer } = await throughConfig('./tiptap.config')

    await expect(resolve('./Callout.vue', importer)).rejects.toThrow(VUE_IN_SERVER_CONFIG)
    await expect(resolve('./Callout.vue?vue&type=style', importer)).rejects.toThrow(VUE_IN_SERVER_CONFIG)
  })

  test('a Vue file imported by a file it imports stops it too', async () => {
    const { resolve, importer } = await throughConfig('./tiptap.config', './callout')

    await expect(resolve('./Callout.vue', importer)).rejects.toThrow(VUE_IN_SERVER_CONFIG)
  })

  test('its other files resolve as the other plugins resolve them', async () => {
    const { importer } = await throughConfig('./tiptap.config', './callout')

    expect(importer).toBe('/site/app/callout.ts')
  })

  test('a Vue file the rest of the server imports is left to the other plugins', async () => {
    const { resolve } = await throughConfig('./tiptap.config')

    expect(await resolve('./Mail.vue', '/site/server/email.ts')).toBeNull()
    expect(await resolve('./Callout.vue', '/site/server/email.ts')).toBeNull()
  })
})

// Finds tiptap.config in the app and its layers, for the editor alone to import.
import { join } from 'node:path'
import { addTemplate, addTypeTemplate, findPath } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'

export function configTemplate(paths: string[]) {
  return [...paths.map((path, index) => `import config${index} from ${JSON.stringify(path)}`), `export default [${paths.map((_, index) => `config${index}`).join(', ')}]`].join('\n')
}

export async function configPaths(layers: string[]) {
  const found = await Promise.all(layers.map(srcDir => findPath(join(srcDir, 'tiptap.config'))))
  return found.filter(path => path !== null).reverse()
}

export async function siteConfigModule(nuxt: Nuxt) {
  return configTemplate(await configPaths(nuxt.options._layers.map(layer => layer.config.srcDir)))
}

export function addTipTapConfig(nuxt: Nuxt, typesPath: string) {
  addTemplate({ filename: 'cwa-tiptap-config.mjs', getContents: () => siteConfigModule(nuxt) })
  addTypeTemplate({ filename: 'cwa-tiptap-config.d.ts', getContents: () => `import type { CwaTipTapConfig } from ${JSON.stringify(typesPath)}\ndeclare const configs: CwaTipTapConfig[]\nexport default configs\n` })
}

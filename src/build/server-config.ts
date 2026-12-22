// Stops the server build with a clear message when a site's tiptap.config brings in a Vue file, which the server can't run.
export const SERVER_CONFIG = '#tiptap-server-config'

export const VUE_IN_SERVER_CONFIG = 'The site\'s server saves shared texts with tiptap.config, so the extensions there cannot import a .vue file. Keep node views out of tiptap.config, or import them from a file that only the browser loads.'

interface ResolveContext {
  resolve: (source: string, importer: string | undefined, options: object) => Promise<{ id: string } | null>
}

export function refuseVueFiles() {
  const fromConfig = new Set<string>()
  return {
    name: 'cwa-tiptap-no-vue-on-server',
    resolveId: {
      order: 'pre' as const,
      async handler(this: ResolveContext, source: string, importer: string | undefined, options: object) {
        if (source !== SERVER_CONFIG && !(importer && fromConfig.has(importer))) {
          return null
        }
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
        if (resolved && /\.vue($|\?)/.test(resolved.id)) {
          throw new Error(`${VUE_IN_SERVER_CONFIG} (${resolved.id})`)
        }
        if (resolved) {
          fromConfig.add(resolved.id)
        }
        return resolved
      },
    },
  }
}

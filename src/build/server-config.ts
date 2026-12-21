// Stops the server build with a clear message when a site's tiptap.config brings in a Vue file, which the server can't run.
export const VUE_IN_SERVER_CONFIG = 'The site\'s server saves shared texts with tiptap.config, so the extensions there cannot import a .vue file. Keep node views out of tiptap.config, or import them from a file that only the browser loads.'

export function refuseVueFiles() {
  return {
    name: 'cwa-tiptap-no-vue-on-server',
    load(id: string) {
      if (/\.vue($|\?)/.test(id)) {
        throw new Error(`${VUE_IN_SERVER_CONFIG} (${id})`)
      }
    },
  }
}

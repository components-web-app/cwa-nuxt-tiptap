// Types the site's tiptap.config files as the server build imports them.
declare module '#tiptap-server-config' {
  import type { CwaTipTapConfig } from '../tiptap/config'

  const configs: CwaTipTapConfig[]
  export default configs
}

// A site's own TipTap settings, from the tiptap.config.ts of the app and its layers.
import type { Extensions } from '@tiptap/core'

export interface CwaTipTapConfig {
  /** Added after the editor's own, in every field. */
  extensions?: Extensions
  /** Rewrites the HTML before it is saved. The editor must read the result back as the same document. */
  toStoredHtml?: (html: string) => string
}

export function defineCwaTipTapConfig(config: CwaTipTapConfig) {
  return config
}

export function mergeConfigs(configs: CwaTipTapConfig[]): Required<CwaTipTapConfig> {
  return {
    extensions: configs.flatMap(config => config.extensions ?? []),
    toStoredHtml: configs.findLast(config => config.toStoredHtml)?.toStoredHtml ?? (html => html),
  }
}

// The TipTap extensions that decide what a text can hold, the same in the browser and on the server.
import type { Extensions } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { ClassAndTitle } from './class-title'
import { HeadingId } from './heading-id'
import { Language } from './language'
import { LinkWithRel } from './link-rel'

export const parseOptions = { preserveWhitespace: true } as const

export function textExtensions(shared: boolean, extra: Extensions = []): Extensions {
  return [
    StarterKit.configure({ link: false, trailingNode: false, ...(shared ? { undoRedo: false as const } : {}) }),
    HeadingId,
    ClassAndTitle,
    Language,
    ...extra,
    LinkWithRel.configure({ openOnClick: false, defaultProtocol: 'https', HTMLAttributes: { target: null } }),
  ]
}

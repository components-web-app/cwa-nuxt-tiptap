// Gives a link that opens in a new tab the rel the API stores for it.
import { getMarkAttributes } from '@tiptap/core'
import { Link } from '@tiptap/extension-link'

const NEW_TAB = ['noopener', 'noreferrer']

function linkRel(target: string | null | undefined, rel: string | null) {
  if (target?.toLowerCase() !== '_blank') {
    return rel
  }
  const types = rel?.toLowerCase().split(/\s+/) ?? []
  return [...(rel ? [rel] : []), ...NEW_TAB.filter(type => !types.includes(type))].join(' ')
}

export const LinkWithRel = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      rel: {
        default: null,
        parseHTML: element => linkRel(element.getAttribute('target'), element.getAttribute('rel')),
      },
    }
  },
  addCommands() {
    const commands = this.parent!()
    return {
      ...commands,
      setLink: attributes => props => commands.setLink!({
        ...attributes,
        ...(attributes.target ? { rel: linkRel(attributes.target, attributes.rel ?? getMarkAttributes(props.state, 'link').rel ?? null) } : {}),
      })(props),
    }
  },
})

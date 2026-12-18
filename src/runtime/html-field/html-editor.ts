// What <CwaHtmlField> gives its editor. The editor emits `ready` once its text is on the page.
import type { CwaHtmlFieldState } from './useCwaHtmlField'

export interface HtmlEditorProps {
  model: CwaHtmlFieldState['resourceModel']
  iri: string
  field: string
  disabled?: boolean
  editorClasses?: string
}

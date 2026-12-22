// Draws another window's caret and selection with square corners, named and coloured as this window's presence knows that person.
export interface CaretUser {
  userId?: string
  color: string
}

export interface CaretPeer {
  name: string
  colour: string
}

const OWN_OTHER_WINDOW = 'You (other window)'
const UNKNOWN = 'Someone'

export function caretFor({ ownUserId, peer }: { ownUserId: () => string | undefined, peer: (userId: string) => CaretPeer | undefined }) {
  function seen(user: CaretUser) {
    const known = user.userId ? peer(user.userId) : undefined
    const own = !!user.userId && user.userId === ownUserId()
    return { name: own ? OWN_OTHER_WINDOW : known?.name ?? UNKNOWN, colour: known?.colour ?? user.color }
  }

  function paint(element: HTMLElement, user: CaretUser) {
    const { name, colour } = seen(user)
    element.style.borderLeftColor = colour
    const label = element.querySelector<HTMLElement>('.cwa-tiptap-caret-label')!
    label.textContent = name
    label.style.backgroundColor = colour
  }

  return {
    render(user: CaretUser) {
      const element = document.createElement('span')
      element.className = 'cwa-tiptap-caret'
      element.dataset.cwaUser = user.userId ?? ''
      element.dataset.cwaColour = user.color
      const label = document.createElement('span')
      label.className = 'cwa-tiptap-caret-label'
      element.append(label)
      paint(element, user)
      return element
    },
    selectionRender(user: CaretUser) {
      return { class: 'cwa-tiptap-selection', style: `background-color: ${seen(user).colour}40` }
    },
    paint,
  }
}

export function relabel(root: ParentNode, carets: ReturnType<typeof caretFor>) {
  root.querySelectorAll<HTMLElement>('.cwa-tiptap-caret').forEach((element) => {
    carets.paint(element, { userId: element.dataset.cwaUser || undefined, color: element.dataset.cwaColour ?? '' })
  })
}

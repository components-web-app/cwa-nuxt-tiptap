// Draws another admin's caret and selection in their presence colour, with square corners, without moving the text.
export interface CaretUser {
  name: string
  color: string
  userId?: string
}

export function caretFor(ownUserId: () => string | undefined) {
  return {
    render(user: CaretUser) {
      const element = document.createElement('span')
      element.className = 'cwa-tiptap-caret'
      element.hidden = !!user.userId && user.userId === ownUserId()
      element.style.borderLeftColor = user.color
      const label = document.createElement('span')
      label.className = 'cwa-tiptap-caret-label'
      label.textContent = user.name
      label.style.backgroundColor = user.color
      element.append(label)
      return element
    },
    selectionRender(user: CaretUser) {
      const own = !!user.userId && user.userId === ownUserId()
      return { class: 'cwa-tiptap-selection', style: own ? '' : `background-color: ${user.color}40` }
    },
  }
}

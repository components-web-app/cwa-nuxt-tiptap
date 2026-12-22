import { describe, expect, test } from 'vitest'
import { caretFor, relabel } from './caret'

const peers: Record<string, { name: string, colour: string }> = {}
const carets = caretFor({ ownUserId: () => '/users/me', peer: id => peers[id] })
const label = (element: HTMLElement) => element.querySelector('.cwa-tiptap-caret-label') as HTMLElement

describe('another window\'s caret, named as this window sees it', () => {
  test('carries only the person\'s id and colour, and shows their name from this window\'s presence', () => {
    peers['/users/sam'] = { name: 'Sam', colour: 'rgb(192, 132, 252)' }
    const element = carets.render({ userId: '/users/sam', color: '#a8a29e' })

    expect([label(element).textContent, label(element).style.backgroundColor, element.style.borderLeftColor, element.hidden]).toEqual(['Sam', 'rgb(192, 132, 252)', 'rgb(192, 132, 252)', false])
  })

  test('the same person\'s other window is drawn, and named as your other window', () => {
    const element = carets.render({ userId: '/users/me', color: '#a8a29e' })

    expect([label(element).textContent, element.hidden]).toEqual(['You (other window)', false])
  })

  test('before presence knows the person, shows Someone in the colour they sent', () => {
    const element = carets.render({ userId: '/users/new', color: 'rgb(1, 2, 3)' })

    expect([label(element).textContent, label(element).style.backgroundColor]).toEqual(['Someone', 'rgb(1, 2, 3)'])
  })

  test('takes the person\'s name and colour when presence knows them later', () => {
    const root = document.createElement('div')
    const element = carets.render({ userId: '/users/late', color: 'rgb(1, 2, 3)' })
    const other = carets.render({ userId: '/users/new', color: 'rgb(1, 2, 3)' })
    root.append(element, other)
    peers['/users/late'] = { name: 'Lee', colour: 'rgb(4, 5, 6)' }

    relabel(root, carets)

    expect([label(element).textContent, label(element).style.backgroundColor, element.style.borderLeftColor, label(other).textContent]).toEqual(['Lee', 'rgb(4, 5, 6)', 'rgb(4, 5, 6)', 'Someone'])
  })

  test('another window\'s selection is drawn in the person\'s colour, also for your own other window', () => {
    peers['/users/kim'] = { name: 'Kim', colour: '#c084fc' }

    expect([carets.selectionRender({ userId: '/users/kim', color: '#a8a29e' }).style, carets.selectionRender({ userId: '/users/me', color: '#010203' }).style]).toEqual(['background-color: #c084fc40', 'background-color: #01020340'])
  })
})

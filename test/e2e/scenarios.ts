import type { Page } from '@playwright/test'
import { control, editor, expect } from './fixtures'

export interface Seen { t: number, editable: boolean, text: string, notices: string, error: boolean, focused: boolean, waiting: boolean, conflict: boolean }

export async function watch(page: Page) {
  await page.evaluate(() => {
    const recorded = window as unknown as { __seen: Seen[] }
    recorded.__seen = []
    const read = () => {
      const found = document.querySelector('.ProseMirror')
      const copy = found?.cloneNode(true) as HTMLElement | undefined
      copy?.querySelectorAll('.cwa-tiptap-caret, [contenteditable="false"]').forEach(caret => caret.remove())
      const state = {
        editable: found?.getAttribute('contenteditable') === 'true' && found.getAttribute('aria-readonly') !== 'true',
        text: copy?.textContent ?? '',
        notices: [...document.querySelectorAll('[role="status"]')].map(notice => notice.textContent).join(' '),
        error: !!document.querySelector('[data-testid="field-state"]')?.textContent?.includes('error'),
        focused: !!found?.contains(document.activeElement),
        waiting: !!document.querySelector('.cwa-tiptap-waiting'),
        conflict: !!document.querySelector('.cwa-tiptap-conflict'),
      }
      const last = recorded.__seen.at(-1)
      if (!last || JSON.stringify({ ...last, t: 0 }) !== JSON.stringify({ ...state, t: 0 })) {
        recorded.__seen.push({ t: Date.now(), ...state })
      }
    }
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
    document.addEventListener('focusin', read)
    document.addEventListener('focusout', () => queueMicrotask(read))
    read()
  })
  return () => page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen)
}

export function problems(page: Page, allowed: RegExp = /$^/) {
  const seen: string[] = []
  page.on('pageerror', error => seen.push(`pageerror ${error.message}`))
  page.on('console', message => message.type() === 'error' && !allowed.test(message.text()) && seen.push(`console ${message.text()}`))
  return seen
}

export const DELETED_DRAFT = /Failed to load resource: the server responded with a status of 404/

export async function typeAtEnd(page: Page, words: string, delay = 40, paragraph = -1) {
  await page.locator('.ProseMirror p').nth(paragraph).click()
  await page.keyboard.press('End')
  await page.keyboard.type(words, { delay })
}

export const publishNow = (page: Page) => page.getByRole('button', { name: 'Publish now' }).click()
export const deleteDraft = (page: Page) => page.getByRole('button', { name: 'Permanently delete draft' }).click()
export const done = (page: Page) => page.getByRole('button', { name: 'Deselect' }).click()
export const edit = (page: Page) => page.getByRole('button', { name: 'Select' }).click()

export async function everyStored(text = '1') {
  const { texts } = await control()
  return [texts[text].live.html, texts[text].draft?.html].filter(Boolean).join(' ')
}

export async function expectEditable(page: Page, timeout = 10_000) {
  await expect(editor(page)).toBeVisible({ timeout })
  await expect(editor(page)).toHaveAttribute('contenteditable', 'true', { timeout })
  await expect(editor(page)).not.toHaveAttribute('aria-readonly', 'true', { timeout })
}

export function inOrder(found: string, words: string[]) {
  let at = -1
  return words.filter((word) => {
    const next = found.indexOf(word, at + 1)
    at = next < 0 ? at : next
    return next < 0
  })
}

export function gone(states: Seen[], pattern: RegExp) {
  const flickers: string[] = []
  states.forEach((state, index) => {
    const before = states[index - 1]
    before && [...before.text.matchAll(pattern)].map(([word]) => word).filter(word => !state.text.includes(word)).forEach(word => flickers.push(`${word} at ${state.t}`))
  })
  return flickers
}

export function lateCaret(page: Page) {
  return page.evaluate(() => {
    const view = (document.querySelector('.ProseMirror') as HTMLElement & { editor: { extensionManager: { extensions: { name: string, options: { provider?: { onMessage: (event: MessageEvent) => void } } }[] } } }).editor
    const provider = view.extensionManager.extensions.find(extension => extension.name === 'collaborationCaret')!.options.provider!
    const receive = provider.onMessage
    const held: MessageEvent[] = []
    const unreported = (event: Event) => event.isTrusted && event.stopImmediatePropagation()
    window.addEventListener('selectionchange', unreported, true)
    provider.onMessage = event => held.push(event)
    const late = window as unknown as { held: () => number, deliver: () => void }
    late.held = () => held.length
    late.deliver = () => {
      window.removeEventListener('selectionchange', unreported, true)
      provider.onMessage = receive
      held.splice(0).forEach(event => receive.call(provider, event))
    }
  })
}

export const heldMessages = (page: Page) => page.evaluate(() => (window as unknown as { held: () => number }).held())

export function deliverOnNextKey(page: Page) {
  return page.evaluate(() => {
    const deliver = () => (window as unknown as { deliver: () => void }).deliver()
    window.addEventListener('keydown', deliver, { capture: true, once: true })
  })
}

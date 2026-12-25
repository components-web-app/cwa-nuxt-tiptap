import type { Page } from '@playwright/test'
import { conflict, control, editor, expect, notice, outcome, plain, restore, stored, test, text } from './fixtures'
import type { Seen } from './scenarios'
import { expectEditable, gone, problems, publishNow, watch } from './scenarios'

const BASE = '<p>Round opening words.</p><p>Middle with no link here.</p><p>Closing words.</p>'
const STATES = '/editor?states'
const WORD = /[abcd]\d{3}z/g

interface Typist { words: string[], stop: () => Promise<void> }

function typist(page: Page, who: string, step: number, spread: number, until: () => boolean = () => false): Typist {
  const words: string[] = []
  let stopped = false
  const running = (async () => {
    for (let index = 1; !stopped && !until(); index++) {
      const word = `${who}${String(index).padStart(3, '0')}z`
      await page.keyboard.type(` ${word}`, { delay: 60 })
      words.push(word)
      const pace = (index * step % spread) + 150
      await page.waitForTimeout(pace)
    }
  })()
  return {
    words,
    stop: async () => {
      stopped = true
      await running
    },
  }
}

async function typeSome(page: Page, who: string, from: number, total: number) {
  const words: string[] = []
  await page.locator('.ProseMirror p').last().click()
  await page.keyboard.press('End')
  for (let index = from; index < from + total; index++) {
    const word = `${who}${String(index).padStart(3, '0')}z`
    await page.keyboard.type(` ${word}`, { delay: 60 })
    words.push(word)
    const pace = 200
    await page.waitForTimeout(pace)
  }
  return words
}

async function caretsAt(a: Page, b: Page) {
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('End')
}

function judged(found: string, required: string[], base = BASE) {
  const lost = required.filter(word => !found.includes(word))
  const repeated = required.filter(word => found.split(word).length > 2)
  const other = required.reduce((left, word) => left.replace(word, ''), found).replace(/\s+/g, '')
  return { lost, repeated, other: other === plain(base).replace(/\s+/g, '') ? '' : other }
}

async function expectJudged(pages: Page[], required: string[], base = BASE) {
  const clean = { lost: [], repeated: [], other: '' }
  await expect.poll(async () => [...await Promise.all(pages.map(async page => judged(await text(page), required, base))), judged(plain(await stored()), required, base)], { timeout: 40_000 }).toEqual([...pages.map(() => clean), clean])
}

function neverCrossed(words: string[], states: Seen[]) {
  return words.filter(word => !states.some(state => state.text.includes(word)))
}

async function opened(open: (on: never, options?: { path?: string, user?: string }) => Promise<Page>, site: never, users: [string, string] = ['admin', 'admin']) {
  await control({ reset: { drafts: true, live: { html: BASE } }, set: { reword: 'none' } })
  const pages = [await open(site, { path: STATES, user: users[0] }), await open(site, { path: STATES, user: users[1] })] as [Page, Page]
  for (const page of pages) {
    await expect.poll(() => text(page), { timeout: 12_000 }).toBe(plain(BASE).replace(/\. /g, '.'))
  }
  return pages
}

test('ops 2: a Publish while the other window types keeps that window\'s focus, leaves the publisher typing within 2 s, and every word is in both windows and the store with none flickering away, asking nobody anything', async ({ site, open }) => {
  test.setTimeout(150_000)
  const [a, b] = await opened(open as never, site as never)
  const errors = [...problems(a), ...problems(b)]
  await caretsAt(a, b)
  const [seenA, seenB] = [await watch(a), await watch(b)]
  let finished = false
  let after = 0
  const typingB = typist(b, 'b', 89, 380, () => finished && ++after > 3)
  await expect(editor(a)).toContainText('b003z')
  const first = await typeSome(a, 'c', 1, 8)
  await publishNow(a)
  await expect.poll(async () => (await control()).log.filter((line: string) => line.startsWith('PUBLISH html 200')).length, { timeout: 15_000 }).toBe(1)
  await expect(outcome(a)).toHaveText('publish done')
  await a.locator('.ProseMirror p').last().click()
  const clicked = Date.now()
  await expectEditable(a, 2_000)
  await a.keyboard.press('End')
  await a.keyboard.type(' c999z')
  await expect(editor(a)).toContainText('c999z', { timeout: 2_000 - (Date.now() - clicked) })
  const second = await typeSome(a, 'c', 9, 8)
  finished = true
  await typingB.stop()

  const required = [...first, 'c999z', ...second, ...typingB.words]
  await expectJudged([a, b], required)
  const [statesA, statesB] = [await seenA(), await seenB()]
  const typingStates = statesB.filter(state => state.t > statesB[0]!.t)
  expect([gone(statesA, WORD), gone(statesB, WORD), [...statesA, ...statesB].filter(state => state.error || state.conflict).length, typingStates.filter(state => !state.focused).length, errors]).toEqual([[], [], 0, 0, []])
  expect([...neverCrossed(typingB.words, statesA), ...neverCrossed([...first, ...second], statesB)].length).toBeLessThanOrEqual(3)
})

test('ops 3: a restore by one admin while the other types saves the typist\'s words before it, and puts each key they press meanwhile in once, after it', async ({ site, open }) => {
  test.setTimeout(150_000)
  await control({ reset: { live: { html: BASE } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES, user: 'other' })]
  await caretsAt(a, b)
  const typingB = typist(b, 'b', 89, 380)
  await expect.poll(() => typingB.words.length, { timeout: 15_000 }).toBeGreaterThan(4)
  const before = typingB.words.slice(0, -1)
  const restored = '<p>Restored opening.</p><p>Restored closing.</p>'
  await restore(a, restored)
  await expect(outcome(a)).toHaveText('restore done', { timeout: 20_000 })
  const done = typingB.words.length
  await expect.poll(() => typingB.words.length, { timeout: 15_000 }).toBeGreaterThan(done + 3)
  await typingB.stop()

  const { writes } = await control()
  const restoredAt = writes.findIndex((write: { user: string, html?: string }) => write.user === 'admin' && write.html === restored)
  const saved = plain(String(writes.slice(0, restoredAt).filter((write: { html?: string }) => write.html).at(-1)?.html))
  expect(before.filter(word => !saved.includes(word))).toEqual([])
  const withoutTyping = (found: string) => found.replace(/ ?b?\d*z/g, '')
  await expect.poll(async () => (await Promise.all([text(a), text(b), stored()])).map(found => withoutTyping(found).includes('Restored opening.') && withoutTyping(found).includes('Restored closing.')), { timeout: 20_000 }).toEqual([true, true, true])
  const later = typingB.words.filter(word => !saved.includes(word)).slice(1)
  await expect.poll(async () => (await Promise.all([text(a), text(b), stored()])).map(found => later.filter(word => found.split(word).length !== 2)), { timeout: 20_000 }).toEqual([[], [], []])
  await expect(notice(b)).toHaveText('Restored by admin')
  expect([await conflict(a).count(), await conflict(b).count()]).toEqual([0, 0])
})

test('ops 5: the API and both windows\' sockets dropping for 2 s while both type loses and repeats no word in either window or the store', async ({ site, open }) => {
  test.setTimeout(150_000)
  const [a, b] = await opened(open as never, site as never)
  await caretsAt(a, b)
  let words = 0
  const typingA = typist(a, 'a', 137, 450, () => ++words > 24)
  const typingB = typist(b, 'b', 89, 380, () => words > 24)
  await expect(editor(b)).toContainText('a008z', { timeout: 30_000 })
  await control({ fail: { mode: 'down', ms: 2_000 } })
  await Promise.all([a, b].map(page => page.context().setOffline(true)))
  await expect.poll(async () => (await control()).failing, { timeout: 10_000 }).toBe(false)
  await Promise.all([a, b].map(page => page.context().setOffline(false)))
  await typingA.stop()
  await typingB.stop()

  await expectJudged([a, b], [...typingA.words, ...typingB.words])
  expect(site.lines(/stopped before saving|Nobody who typed|unhandledRejection/)).toEqual([])
})

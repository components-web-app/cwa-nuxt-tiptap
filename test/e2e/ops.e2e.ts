import type { Page } from '@playwright/test'
import { control, editor, expect, field, keepingMine, plain, stored, test, text, version } from './fixtures'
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

test('ops 2: a Publish while the other window types keeps that window\'s focus, leaves the publisher editable within 2 s, and every word is in both windows and the store once those asked keep theirs, with none flickering away', async ({ site, open }) => {
  test.setTimeout(150_000)
  const [a, b] = await opened(open as never, site as never)
  const errors = [...problems(a), ...problems(b)]
  await caretsAt(a, b)
  const [seenA, seenB] = [await watch(a), await watch(b)]
  const keeping = keepingMine([a, b])
  let finished = false
  let after = 0
  const typingB = typist(b, 'b', 89, 380, () => finished && ++after > 3)
  await expect(editor(a)).toContainText('b003z')
  const first = await typeSome(a, 'c', 1, 8)
  await publishNow(a)
  await expect.poll(async () => (await control()).log.filter((line: string) => line.startsWith('PUBLISH html 200')).length, { timeout: 15_000 }).toBe(1)
  await expect(version(a)).toHaveText('Live')
  await a.locator('.ProseMirror p').last().click()
  await expectEditable(a, 2_000)
  const second = await typeSome(a, 'c', 9, 8)
  finished = true
  await typingB.stop()

  const required = [...first, ...second, ...typingB.words]
  await expectJudged([a, b], required)
  await keeping()
  const [statesA, statesB] = [await seenA(), await seenB()]
  const typingStates = statesB.filter(state => state.t > statesB[0]!.t)
  expect([gone(statesA, WORD), gone(statesB, WORD), [...statesA, ...statesB].filter(state => state.error).length, typingStates.filter(state => !state.focused).length, errors]).toEqual([[], [], 0, 0, []])
  expect([...neverCrossed(typingB.words, statesA), ...neverCrossed([...first, ...second], statesB)].length).toBeLessThanOrEqual(3)
})

test('ops 3: a restore by one admin asks only the other, who is read-only while asked and whose refused keys never show; Keep mine keeps their words, and their typing after is everywhere', async ({ site, open }) => {
  test.setTimeout(150_000)
  const [a, b] = await opened(open as never, site as never, ['admin', 'other'])
  await caretsAt(a, b)
  const typingB = typist(b, 'b', 89, 380)
  await expect(editor(a)).toContainText('b002z')
  const marker = `versionone${Date.now()}`
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  await a.keyboard.type(` ${marker}`)
  await expect.poll(stored, { timeout: 20_000 }).toContain(marker)
  await publishNow(a)
  await expect(version(a)).toHaveText('Live', { timeout: 15_000 })
  await a.locator('.ProseMirror p').last().click()
  await expectEditable(a, 5_000)
  await a.keyboard.press('End')
  await a.keyboard.type(' versiontwo')
  await expect.poll(stored, { timeout: 20_000 }).toContain('versiontwo')
  await control({ set: { refuse: 1000 } })
  const unsaved = typingB.words.length
  await expect.poll(() => typingB.words.length, { timeout: 15_000 }).toBeGreaterThan(unsaved + 1)
  await typingB.stop()
  const before = [...typingB.words]
  await expect.poll(() => text(a), { timeout: 10_000 }).toContain(before.at(-1)!)
  await control({ outside: (await control()).live.html, by: '/_api/users/admin' })

  await expect(b.getByTestId('remote-change-keep')).toBeVisible({ timeout: 15_000 })
  await expect(a.getByTestId('remote-change')).toHaveCount(0)
  await expect(field(b)).toHaveAttribute('aria-readonly', 'true')
  const [shownA, shownB] = [await text(a), await text(b)]
  await b.keyboard.type(' refused1')
  expect([await text(a), await text(b)]).toEqual([shownA, shownB])
  await control({ set: { refuse: 0 } })
  await b.getByTestId('remote-change-keep').click()
  await b.locator('.ProseMirror p').last().click()
  await expectEditable(b, 2_000)
  const later = await typeSome(b, 'd', 1, 5)

  await expectJudged([a, b], [...before, ...later, marker], `${BASE} versiontwo`)
  expect([(await text(a)).includes('refused1'), (await text(b)).includes('refused1')]).toEqual([false, false])
})

test('ops 4: a restore by one admin asks only the other, who is read-only while asked; Use theirs keeps the restore, the prompt goes at once, and their typing after is everywhere', async ({ site, open }) => {
  test.setTimeout(150_000)
  const [a, b] = await opened(open as never, site as never, ['admin', 'other'])
  await caretsAt(a, b)
  const typingA = typist(a, 'a', 137, 450)
  await expect(editor(b)).toContainText('a002z')
  const marker = `versionone${Date.now()}`
  await b.locator('.ProseMirror p').last().click()
  await b.keyboard.press('End')
  await b.keyboard.type(` ${marker}`)
  await expect.poll(stored, { timeout: 20_000 }).toContain(marker)
  await typingA.stop()
  await expect.poll(stored, { timeout: 20_000 }).toContain(typingA.words.at(-1)!)
  await publishNow(b)
  await expect(version(b)).toHaveText('Live', { timeout: 15_000 })
  const restored = (await control()).live.html
  await b.locator('.ProseMirror p').last().click()
  await expectEditable(b, 5_000)
  await b.keyboard.press('End')
  await b.keyboard.type(' versiontwo')
  await expect.poll(stored, { timeout: 20_000 }).toContain('versiontwo')
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  await a.keyboard.type(' unsavedtyping')
  await expect.poll(() => text(b), { timeout: 10_000 }).toContain('unsavedtyping')
  await control({ set: { refuse: 1000 } })
  await a.keyboard.type(' moreunsaved')
  await expect.poll(() => text(b), { timeout: 10_000 }).toContain('moreunsaved')
  await control({ outside: restored, by: '/_api/users/other' })

  await expect(a.getByTestId('remote-change-accept')).toBeVisible({ timeout: 15_000 })
  await expect(b.getByTestId('remote-change')).toHaveCount(0)
  await expect(field(a)).toHaveAttribute('aria-readonly', 'true')
  const [shownA, shownB] = [await text(a), await text(b)]
  await a.keyboard.type(' refused1')
  expect([await text(a), await text(b)]).toEqual([shownA, shownB])
  await control({ set: { refuse: 0 } })
  await a.getByTestId('remote-change-accept').click()
  await expect(a.getByTestId('remote-change-accept')).toHaveCount(0, { timeout: 5_000 })
  await a.locator('.ProseMirror p').last().click()
  await expectEditable(a, 2_000)
  const later = await typeSome(a, 'c', 1, 5)

  await expectJudged([a, b], [...later], restored)
  for (const page of [a, b]) {
    expect([(await text(page)).includes('refused1'), (await text(page)).includes('versiontwo')]).toEqual([false, false])
  }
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

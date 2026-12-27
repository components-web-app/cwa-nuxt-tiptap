import { writeFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { control, editor, expect, plain, stored, test, text } from './fixtures'
import { gone, publishNow, watch } from './scenarios'

const BASE = '<p>Round opening words.</p><p>Closing words.</p>'
const WORD = /[ab]\d{3}z/g

async function backIn(page: Page, where: 'first' | 'last') {
  const inside = await page.evaluate(() => !!document.querySelector('.ProseMirror')?.contains(document.activeElement))
  if (!inside) {
    await page.locator('.ProseMirror p')[where]().click().catch(() => {})
    await page.keyboard.press('End').catch(() => {})
  }
}

function typist(page: Page, who: string, until: () => boolean, where: 'first' | 'last') {
  const words: string[] = []
  let paused: Promise<void> | undefined
  const running = (async () => {
    for (let index = 1; !until(); index++) {
      await paused
      await backIn(page, where)
      const word = `${who}${String(index).padStart(3, '0')}z`
      await page.keyboard.type(` ${word}`, { delay: 50 })
      words.push(word)
      await page.waitForTimeout(300 + (index * 97 % 500))
    }
  })()
  return { words, done: running, while: async (act: () => Promise<void>) => {
    let resume = () => {}
    paused = new Promise(resolve => resume = resolve)
    await new Promise(resolve => setTimeout(resolve, 800))
    await act()
    paused = undefined
    resume()
  } }
}

for (const round of [1, 2, 3, 4, 5, 6]) {
  test(`probe ${round}: both type through a Publish on a slow publisher, and no word shown is ever wiped`, async ({ site, open }) => {
    test.setTimeout(120_000)
    await control({ reset: { drafts: true, live: { html: BASE } }, set: { reword: 'none', delay: [200, 1500] } })
    const a = await open(site as never, { path: '/editor?states', user: 'admin' } as never) as Page
    const b = await open(site as never, { path: '/editor?states', user: 'admin' } as never) as Page
    for (const page of [a, b]) {
      await expect.poll(() => text(page), { timeout: 12_000 }).toBe(plain(BASE).replace(/\. /g, '.'))
    }
    for (const page of [a, b]) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    }
    const [seenA, seenB] = [await watch(a), await watch(b)]
    let stop = false
    const typingA = typist(a, 'a', () => stop, 'last')
    const typingB = typist(b, 'b', () => stop, 'first')
    await expect(editor(a)).toContainText('a004z', { timeout: 30_000 })
    await typingA.while(() => publishNow(a))
    await a.waitForTimeout(25_000)
    stop = true
    await Promise.all([typingA.done, typingB.done])
    await a.waitForTimeout(5_000)

    const [statesA, statesB] = [await seenA(), await seenB()]
    writeFileSync(`/private/tmp/claude-501/s/164078802382/scratchpad/probe-${round}.json`, JSON.stringify({ statesA, statesB, log: site.log.slice(-400), times: site.times.slice(-400) }))
    const lastA = statesA.at(-1)!.text
    const shownA = [...lastA.matchAll(WORD)].map(([word]) => word)
    const store = plain(await stored())
    expect({ goneA: gone(statesA, WORD), goneB: gone(statesB, WORD), notStored: shownA.filter(word => !store.includes(word)), lost: [...typingA.words, ...typingB.words].filter(word => !store.includes(word)), conflict: [...statesA, ...statesB].some(state => state.conflict), inPlaceA: store.includes(`Closing words. ${typingA.words.join(' ')}`), inPlaceB: store.includes(`Round opening words. ${typingB.words.join(' ')}`) }).toEqual({ goneA: [], goneB: [], notStored: [], lost: [], conflict: false, inPlaceA: true, inPlaceB: true })
  })
}

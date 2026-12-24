import type { Page } from '@playwright/test'
import { START, control, count, editor, expect, field, fieldState, held, keepingMine, plain, stored, test, text, version } from './fixtures'
import { DELETED_DRAFT, deleteDraft, done, edit, everyStored, expectEditable, inOrder, problems, publishNow, typeAtEnd, watch } from './scenarios'

const STATES = '/editor?states'

test.beforeEach(async () => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
})

async function publishedWith(page: Page, word: string) {
  await typeAtEnd(page, ` ${word}`)
  await expect(version(page)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(stored, { timeout: 20_000 }).toContain(word)
  await publishNow(page)
  await expect(version(page)).toHaveText('Live', { timeout: 20_000 })
  await expect.poll(async () => (await control()).live.html).toContain(word)
}

async function draftWith(page: Page, word: string) {
  await typeAtEnd(page, ` ${word}`)
  await expect(version(page)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(stored, { timeout: 20_000 }).toContain(word)
}

for (const away of ['comes back at once', 'comes back once the text has unloaded', 'comes back to a server started again']) {
  test(`themes tcold: a deleted draft of a published text never comes back when its only window leaves the page and ${away}, and typing after it saves no row with the deleted word`, async ({ site, open }) => {
    const a = await open(site, { path: STATES })
    const errors = problems(a, away.includes('started again') ? /404|ERR_CONNECTION_REFUSED|NUXT_E1005|Hydration completed but contains mismatches/ : DELETED_DRAFT)
    await publishedWith(a, 'pub123456')
    await draftWith(a, 'CD123456')
    await deleteDraft(a)
    await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
    await a.goto(`${site.origin}/field`)
    away.includes('unloaded') && await expect.poll(() => site.lines(/ unloaded /).length, { timeout: 15_000 }).toBeGreaterThan(0)
    away.includes('started again') && await site.restart()
    await a.goto(`${site.origin}${STATES}`)
    await expectEditable(a, 20_000)

    await expect.poll(() => text(a), { timeout: 10_000 }).toBe('FirstLast pub123456')
    await typeAtEnd(a, ' ok')
    await expect.poll(stored, { timeout: 20_000 }).toContain(' ok')
    expect([(await everyStored()).includes('CD123456'), errors]).toEqual([false, []])
  })
}

test('themes tcold STAY: typing at once after deleting a draft waits for the published text, then goes into it and is stored, and after a reload the deleted word is in neither the editor nor any stored row', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  const errors = problems(a, DELETED_DRAFT)
  await publishedWith(a, 'pub654321')
  await draftWith(a, 'CD654321')
  await deleteDraft(a)
  await typeAtEnd(a, 'q0', 20)
  await expect(editor(a)).toContainText('q0', { timeout: 5_000 })
  await expect.poll(stored, { timeout: 20_000 }).toContain('q0')
  await a.reload()
  await expectEditable(a, 20_000)

  await expect.poll(() => text(a)).toBe('FirstLast pub654321q0')
  await typeAtEnd(a, ' ok')
  await expect.poll(stored, { timeout: 20_000 }).toContain(' ok')
  expect([(await everyStored()).includes('CD654321'), errors]).toEqual([false, []])
})

for (const reselect of ['clicked again', 'not clicked']) {
  test(`themes tdraft: deleting a draft while its text is ${reselect} is never editable with the deleted word after it locks, ends editable without it and with no failed save, and types again after Done and Edit`, async ({ site, open }) => {
    const a = await open(site, { path: STATES })
    const errors = problems(a, DELETED_DRAFT)
    await draftWith(a, 'DD1234')
    const states = await watch(a)
    await deleteDraft(a)
    reselect === 'clicked again' ? await a.locator('.ProseMirror p').first().click() : await a.mouse.click(4, 400)

    await expect.poll(async () => (await states()).at(-1), { timeout: 45_000 }).toMatchObject({ editable: true, text: 'FirstLast' })
    const seen = await states()
    const locked = seen.findIndex(state => !state.editable)
    expect([locked >= 0, seen.slice(locked).filter(state => state.editable && state.text.includes('DD1234')), seen.filter(state => state.error), await version(a).textContent()]).toEqual([true, [], [], 'Live'])
    await done(a)
    await edit(a)
    await a.locator('.ProseMirror p').first().click()
    await expectEditable(a)
    await typeAtEnd(a, ' ok')
    await expect(editor(a)).toContainText(' ok')
    await expect(fieldState(a)).not.toContainText('error')
    expect(errors).toEqual([])
  })
}

test('themes lock: a Publish in one window while another types shows the other why, publishes the words before it, and keeps every one of the other\'s 40 words in order in its next draft, which a visitor never sees', async ({ site, open, browser }) => {
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  await typeAtEnd(b, ' warm', 60)
  await expect.poll(stored, { timeout: 20_000 }).toContain('warm')
  await expect(version(a)).toHaveText('Draft')
  const states = await watch(b)
  const words = Array.from({ length: 40 }, (_, index) => `w${index}`)
  const typing = (async () => {
    for (const word of words) {
      await b.keyboard.type(` ${word}`, { delay: 30 })
      await b.waitForTimeout(120)
    }
  })()
  await expect(editor(b)).toContainText('w5')
  await publishNow(a)
  await typing

  await expect.poll(async () => inOrder(await text(b), words.map(word => ` ${word}`)), { timeout: 20_000 }).toEqual([])
  await expect.poll(async () => inOrder(plain(await stored()), words.map(word => ` ${word}`)), { timeout: 20_000 }).toEqual([])
  const seen = await states()
  const shownHeld = seen.findIndex(state => state.notices.includes('Publishing… What you type goes in once it is done.'))
  const published = plain((await control()).live.html)
  const before = words.filter(word => count(published, word) === 1)
  const shown = await text(b)
  expect([shownHeld >= 0, seen.slice(shownHeld).some(state => !state.notices.includes('Publishing…')), published.includes('warm'), before, words.map(word => count(shown, word))]).toEqual([true, true, true, words.slice(0, before.length), words.map(() => 1)])
  before.length < words.length && await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })

  const visitor = await (await browser.newContext()).newPage()
  let sockets = 0
  visitor.on('websocket', () => sockets++)
  await visitor.goto(`${site.origin}/live`)
  await expect(visitor.locator('article')).toContainText('warm')
  expect([await visitor.locator('.ProseMirror').count(), sockets, errors]).toEqual([0, 0, []])
  await visitor.context().close()
})

for (const variant of ['at once', 'after Done then Edit']) {
  test(`template draft-delete ${variant}: the deleted draft's words are gone, the first click and keys land within 5 s, typing saves with no failed save, and Done gives Edit back`, async ({ site, open }) => {
    const a = await open(site, { path: STATES })
    const mark = variant === 'at once' ? 'one' : 'two'
    await draftWith(a, `draft${mark}`)
    await deleteDraft(a)
    if (variant !== 'at once') {
      await done(a)
      await edit(a)
    }
    await a.locator('.ProseMirror p').last().click()
    await expect.poll(() => text(a), { timeout: 10_000 }).not.toContain('draft')
    await a.locator('.ProseMirror p').first().click()
    await a.keyboard.type(`Q${mark}`)
    await expect(editor(a)).toContainText(`Q${mark}`, { timeout: 5_000 })
    await typeAtEnd(a, ` kept${mark}`)
    await expect.poll(stored, { timeout: 20_000 }).toContain(`kept${mark}`)
    await expect(fieldState(a)).not.toContainText('error')
    await done(a)

    await expect(a.getByRole('button', { name: 'Select' })).toBeVisible({ timeout: 15_000 })
    await expect(fieldState(a)).not.toContainText('error')
  })
}

test('template lock survives reload: a fresh window opened after a draft was deleted and its window closed types at its first try, within 5 s of being ready', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  await draftWith(a, 'lockprobe')
  await deleteDraft(a)
  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  await done(a)
  await a.context().close()
  const b = await open(site, { path: STATES })
  const ready = Date.now()
  await typeAtEnd(b, ' z1', 20)

  await expect(editor(b)).toContainText('z1', { timeout: 5_000 })
  expect(Date.now() - ready).toBeLessThan(5_000)
  await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })
})

const TOPIC = '<p>This text belongs to the topic.</p><ul><li><p>One</p></li><li><p>Two</p></li></ul>'

interface Typed { word: string, from: number, to: number }

function placed(found: string, inner: Typed[], outer: Typed[]) {
  const wrong: string[] = []
  const cuts: { at: number, first: Typed }[] = []
  let rest = ''
  let from = 0
  let following = false
  for (const typed of inner) {
    const word = typed.word.trim()
    const at = found.indexOf(word, from)
    if (at < 0 || found.split(word).length !== 2) {
      wrong.push(`${word} ${found.split(word).length - 1} times or out of order`)
      following = false
      continue
    }
    const start = found[at - 1] === ' ' && at - 1 >= from ? at - 1 : at
    if (start !== from || !following) {
      cuts.push({ at: rest.length + start - from, first: typed })
    }
    following = true
    rest += found.slice(from, start)
    from = at + word.length
  }
  rest += found.slice(from)
  from = 0
  for (const typed of outer) {
    const word = typed.word.trim()
    const at = rest.indexOf(word, from)
    if (at < 0 || rest.split(word).length !== 2) {
      wrong.push(`${word} ${rest.split(word).length - 1} times or out of order`)
      continue
    }
    const end = at + word.length
    cuts.filter(cut => cut.at > at && cut.at < end && !(typed.from <= cut.first.to && cut.first.from <= typed.to)).forEach(cut => wrong.push(`${typed.word.trim()} split by ${cut.first.word.trim()}, not typed at once`))
    from = end
  }
  return wrong
}

function byTypist(found: string, a: Typed[], b: Typed[]) {
  const [first, second] = [placed(found, a, b), placed(found, b, a)]
  return first.length && second.length ? [...first, `in ${found}`] : []
}

async function keyed(page: Page, word: string, keys: Record<string, boolean[]>, away: string[], typed: Typed[]) {
  const from = Date.now()
  const focused = () => page.evaluate(() => !!document.activeElement?.closest('.ProseMirror')?.hasAttribute('contenteditable'))
  await focused() || away.push(word)
  const got: boolean[] = []
  for (const key of word) {
    await page.keyboard.type(key)
    got.push(await page.evaluate((typed) => {
      const selection = getSelection()
      const node = selection?.anchorNode
      return !!node && node.nodeType === 3 && node.textContent![selection!.anchorOffset - 1] === typed && !!node.parentElement?.closest('.ProseMirror')
    }, key))
    await page.waitForTimeout(45)
  }
  keys[word.trim()] = got
  typed.push({ word, from, to: Date.now() })
}

test('tryCWA round 14: one window publishing while both type, keystroke by keystroke, keeps each typist\'s words whole once those asked about typing the publish did not take keep theirs, once and in their order in either window and the store, split only by the other\'s run typed at once at the same spot, and never takes the other\'s cursor', async ({ site, open }) => {
  test.setTimeout(180_000)
  await control({ reset: { drafts: true, live: { html: TOPIC } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  const keeping = keepingMine([a, b])
  const keys: Record<string, boolean[]> = {}
  const away: string[] = []
  const typedA: Typed[] = []
  const typedB: Typed[] = []
  await a.locator('.ProseMirror li').last().click()
  await a.keyboard.press('End')
  let stop = false
  let wordsA = 0
  let editableAfter = -1
  const alpha = (async () => {
    while (!stop) {
      await keyed(a, ` alpha${++wordsA}.`, keys, [], typedA)
      await a.waitForTimeout(250)
      if (wordsA === 10) {
        await publishNow(a)
        await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
        const clicked = Date.now()
        await a.locator('.ProseMirror li').last().click()
        await expectEditable(a, 4_000)
        editableAfter = Date.now() - clicked
        await a.keyboard.press('End')
      }
    }
  })()
  await b.locator('.ProseMirror li').last().click()
  await b.keyboard.press('End')
  for (let n = 1; n <= 30; n++) {
    await keyed(b, ` bravo${n}.`, keys, away, typedB)
  }
  await expect.poll(() => wordsA, { timeout: 60_000 }).toBeGreaterThan(10)
  stop = true
  await alpha

  await expect.poll(async () => [byTypist(await text(a), typedA, typedB), byTypist(await text(b), typedA, typedB), byTypist(await stored(), typedA, typedB)], { timeout: 30_000 }).toEqual([[], [], []])
  await keeping()
  const kept = await stored()
  const missing = [placed(kept, typedA, typedB), placed(kept, typedB, typedA)].sort((x, y) => x.length - y.length)[0]!.join(' ')
  const wiped = Object.entries(keys).filter(([word, got]) => got.some(Boolean) && missing.includes(`${word} 0 times`)).map(([word]) => word)
  expect([wiped, away, editableAfter >= 0, errors]).toEqual([[], [], true, []])
  await expect(fieldState(a)).not.toContainText('error')
  await expect(fieldState(b)).not.toContainText('error')
})

test('tryCWA dd87: after a draft is deleted the text is editable at the first click, again after Done and Edit, and typing then is shown and stored without the deleted word', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: TOPIC } }, set: { reword: 'none' } })
  const a = await open(site, { path: STATES })
  await field(a).getByText('This text belongs to the topic').click()
  await expectEditable(a)
  await a.keyboard.press('End')
  await a.keyboard.type(' typed87', { delay: 40 })
  await expect(a.getByRole('button', { name: 'Publish now' })).toBeVisible({ timeout: 10_000 })
  await expect.poll(stored, { timeout: 10_000 }).toContain('typed87')
  await deleteDraft(a)
  await expect(editor(a)).not.toContainText('typed87', { timeout: 10_000 })
  await field(a).getByText('This text belongs to the topic').click()
  await expectEditable(a, 3_000)
  await done(a)
  await edit(a)
  await field(a).getByText('This text belongs to the topic').click()
  await expectEditable(a)
  await a.keyboard.press('End')
  await a.keyboard.type(' after87', { delay: 40 })

  await expect(editor(a)).toContainText('after87')
  await expect.poll(stored, { timeout: 10_000 }).toContain('after87')
  await expect(fieldState(a)).not.toContainText('error')
  expect([(await everyStored()).includes('typed87'), (await text(a)).includes('typed87')]).toEqual([false, false])
})

test('module 87: after Delete draft the published text is back, and selecting it again, at once or after leaving edit mode, writes nothing and brings no draft back', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: '<p>Live text</p>' } }, set: { reword: 'none' } })
  const a = await open(site, { path: STATES })
  await draftWith(a, 'typed')
  await deleteDraft(a)
  await expect(editor(a)).toHaveText('Live text', { timeout: 10_000 })
  await expect.poll(async () => (await control()).log).toContain('DELETE html 204 admin')
  const deletedAt = (await control()).log.indexOf('DELETE html 204 admin') + 1
  await a.locator('.ProseMirror p').click()
  await expectEditable(a)
  await done(a)
  await edit(a)
  await a.locator('.ProseMirror p').click()
  await expectEditable(a)
  await expect(editor(a)).toHaveText('Live text')

  const { log, draft, live } = await control()
  expect([log.slice(deletedAt).filter((line: string) => /^(PATCH|PUBLISH|DELETE) html 2/.test(line)), draft, live.html]).toEqual([[], undefined, '<p>Live text</p>'])
})

test('module 88: a first edit of a published text makes a draft, and publishing it leaves none', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  await expect(version(a)).toHaveText('Live')
  await typeAtEnd(a, '!')
  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(async () => (await control()).draft?.html, { timeout: 20_000 }).toBe('<p>First</p><p>Last!</p>')
  await publishNow(a)

  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  const { draft, live } = await control()
  expect([draft, live.html]).toEqual([undefined, '<p>First</p><p>Last!</p>'])
})

test('module hand-off 1: every save of a co-edited text stores its shared state after its HTML', async ({ site, open }) => {
  const a = await open(site)
  await typeAtEnd(a, ' one')
  await expect.poll(stored, { timeout: 20_000 }).toContain('one')
  await typeAtEnd(a, ' two')
  await expect.poll(stored, { timeout: 20_000 }).toContain('two')

  const writes = ((await control()).sites as string[]).map(line => line.split(' ').slice(0, 2).join(' ')).filter(line => line !== 'GET state')
  const html = writes.flatMap((line, index) => line === 'PATCH html' ? [writes[index + 1]] : [])
  expect([html.length, html.every(next => next === 'PATCH state')]).toEqual([2, true])
})

test('module hand-off 2: Link opens its popover on the selected words with the address focused, and Enter links them and saves', async ({ site, open }) => {
  const a = await open(site)
  await a.locator('.ProseMirror p').last().dblclick()
  await a.getByRole('button', { name: 'Link' }).click()
  const address = a.getByRole('dialog').getByRole('textbox').first()
  await expect(address).toBeFocused()
  await address.fill('https://example.com/')
  await address.press('Enter')

  await expect.poll(stored, { timeout: 20_000 }).toContain('<a href="https://example.com/"')
  await expect(editor(a).getByRole('link', { name: 'Last' })).toBeVisible()
})

test('ops 1 (scenario 87): on three published texts, deleting the draft and clicking the text at once is editable within 10 s and stays so, shows the published text, and is editable again after Done and Edit', async ({ site, open }) => {
  test.setTimeout(150_000)
  await control({ reset: { drafts: true, live: { html: START }, texts: { 2: START, 3: START } }, set: { reword: 'none' } })
  for (const id of ['1', '2', '3']) {
    const a = await open(site, { path: `${STATES}&text=${id}` })
    await a.locator('.ProseMirror p').last().click()
    await expectEditable(a)
    await a.keyboard.press('End')
    await a.keyboard.type(' typed')
    await expect(a.getByRole('button', { name: 'Publish now' })).toBeVisible({ timeout: 20_000 })
    const states = await watch(a)
    await deleteDraft(a)
    await a.locator('.ProseMirror p').last().click()

    await expect.poll(async () => (await states()).at(-1), { timeout: 10_000 }).toMatchObject({ editable: true, error: false, text: 'FirstLast' })
    const ok = (await states()).length - 1
    await a.keyboard.press('End')
    await a.keyboard.type(' still')
    await expect.poll(() => stored(id), { timeout: 20_000 }).toContain('still')
    const seen = (await states()).slice(ok)
    expect([seen.filter(state => !state.editable || state.error || state.text.includes('typed')), (await control()).texts[id].live.html]).toEqual([[], START])
    await done(a)
    await edit(a)
    await a.locator('.ProseMirror p').last().click()
    await expectEditable(a)
    await expect(fieldState(a)).not.toContainText('error')
    await expect.poll(() => text(a)).toBe('FirstLast still')
    await a.context().close()
  }
})

test.describe('the publish lock with a held window', () => {
  test('a window that Publishes shows its own notice while it runs and none after', async ({ site, open }) => {
    const a = await open(site, { path: STATES })
    await draftWith(a, 'mine')
    const states = await watch(a)
    await publishNow(a)
    await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
    await expect(held(a)).toHaveCount(0)
    expect((await states()).some(state => state.notices.includes('Publishing…'))).toBe(true)
  })
})

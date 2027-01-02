import type { Page } from '@playwright/test'
import { API, LOCKED, START, conflict, control, copied, copyOnly, count, editor, expect, field, fieldState, held, holdActions, networkOf, notice, outcome, plain, releaseActions, restore, stored, test, text, version } from './fixtures'
import { hashText } from '../../src/runtime/server/text/hash'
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
  test(`themes tdraft: deleting a draft while its text is ${reselect} locks it, never writes the deleted word after, ends editable without it and with no failed save, and types again after Done and Edit`, async ({ site, open }) => {
    const a = await open(site, { path: STATES })
    const errors = problems(a, DELETED_DRAFT)
    await draftWith(a, 'DD1234')
    const states = await watch(a)
    const writesBefore = (await control()).writes.length
    await deleteDraft(a)
    reselect === 'clicked again' ? await a.locator('.ProseMirror p').first().click() : await a.mouse.click(4, 400)

    await expect.poll(async () => (await states()).at(-1), { timeout: 45_000 }).toMatchObject({ editable: true, text: 'FirstLast' })
    const seen = await states()
    const after = (await control()).writes.slice(writesBefore).filter((write: { html?: string }) => write.html?.includes('DD1234'))
    expect([seen.some(state => !state.editable), after, seen.filter(state => state.error), await version(a).textContent()]).toEqual([true, [], [], 'Live'])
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

test('themes lock: keys typed while someone publishes go into the next draft in order, and a visitor never sees them, nor any editor', async ({ site, open, browser }) => {
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  await typeAtEnd(b, ' warm', 60)
  await expect.poll(stored, { timeout: 20_000 }).toContain('warm')
  await expect(version(a)).toHaveText('Draft')
  const states = await watch(b)
  const words = Array.from({ length: 30 }, (_, index) => `w${index}`)
  let typed = 0
  const typing = (async () => {
    for (const word of words) {
      await b.keyboard.type(` ${word}`, { delay: 30 })
      typed++
      await b.waitForTimeout(120)
    }
  })()
  await expect(editor(b)).toContainText('w5')
  await holdActions(a)
  await publishNow(a)
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  const lockedAt = typed
  await expect.poll(() => typed, { timeout: 10_000 }).toBeGreaterThan(lockedAt + 4)
  await releaseActions(a)
  await typing

  await expect.poll(async () => inOrder(await text(b), words.map(word => ` ${word}`)), { timeout: 20_000 }).toEqual([])
  await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(async () => inOrder(plain(await stored()), words.map(word => ` ${word}`)), { timeout: 20_000 }).toEqual([])
  const published = plain((await control()).live.html)
  const during = words.slice(lockedAt + 1, lockedAt + 4)
  const shown = await text(b)
  const seen = await states()
  const lockShown = seen.findIndex(state => state.notices.includes(LOCKED))
  expect([lockShown >= 0, seen.at(-1)!.notices.includes(LOCKED), published.includes('warm'), during.filter(word => count(published, word)), words.map(word => count(shown, word))]).toEqual([true, false, true, [], words.map(() => 1)])

  const visitor = await (await browser.newContext()).newPage()
  let sockets = 0
  visitor.on('websocket', () => sockets++)
  await visitor.goto(`${site.origin}/live`)
  await expect(visitor.locator('article')).toContainText('warm')
  expect([await visitor.locator('.ProseMirror').count(), sockets, during.filter(word => count(plain(String(published)), word)), errors]).toEqual([0, 0, [], []])
  await expect(visitor.locator('article')).not.toContainText(during[0]!)
  await visitor.context().close()
})

const counted = (found: string, words: string[]) => words.map(word => count(found, word))
const APART = '<p>First<br />line</p><p>Last</p>'
const textWritesAfterDelete = (log: string[]) => log.slice(log.indexOf('DELETE html 204 admin') + 1).filter(line => /^PATCH html/.test(line))

test('themes delete: an admin typing while their other window deletes the draft of a live text the API stores in another form than the editor writes has their words saved into the draft first, is shown the keys they press meanwhile in the conflict message with "Deleted by admin", with no draft made and nothing written to the live text, and Keep mine stores each once in a new draft with the words the deleter typed after', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: APART } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
  await typeAtEnd(b, ' warm', 60)
  await expect.poll(stored, { timeout: 20_000 }).toContain('warm')
  await expect(version(a)).toHaveText('Draft')
  const states = await watch(b)
  const words = Array.from({ length: 30 }, (_, index) => `d${String(index).padStart(2, '0')}z`)
  let typed = 0
  const typing = (async () => {
    for (const word of words) {
      await b.keyboard.type(` ${word}`, { delay: 30 })
      typed++
      await b.waitForTimeout(120)
    }
  })()
  await expect(editor(b)).toContainText('d05z')
  await holdActions(a)
  await deleteDraft(a)
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  const lockedAt = typed
  await expect.poll(() => typed, { timeout: 10_000 }).toBeGreaterThan(lockedAt + 4)
  await releaseActions(a)
  await typing

  const before = words.slice(0, lockedAt - 1)
  const during = words.slice(lockedAt + 1, lockedAt + 4)
  await expect(conflict(b)).toContainText('Deleted by admin', { timeout: 20_000 })
  const shown = await text(b)
  await a.waitForTimeout(2_000)
  const { writes, texts, log } = await control()
  const saved = before.filter(word => writes.some((write: { html?: string }) => write.html && count(plain(write.html), word)))
  const deleterNotices = await notice(a).count()
  const after = ['t01z', 't02z']
  await typeAtEnd(a, after.map(word => ` ${word}`).join(''), 40, 0)
  await expect.poll(() => once(after), { timeout: 20_000 }).toEqual(after.map(() => 1))
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect.poll(() => once([...during, ...after]), { timeout: 20_000 }).toEqual([...during, ...after].map(() => 1))
  const seen = await states()
  expect([saved, before.filter(word => count(shown, word)), counted(shown, during), shown.includes('warm'), texts['1'].draft, textWritesAfterDelete(log), seen.some(state => state.conflict), deleterNotices, errors]).toEqual([before, [], during.map(() => 0), false, undefined, [], true, 0, []])
})

const RESTARTED = /404|ERR_CONNECTION_REFUSED|NUXT_E1005|Hydration completed but contains mismatches/

async function deletedWhileAway(a: Page, b: Page, offline: () => Promise<void>, restart?: () => Promise<void>) {
  await b.context().setOffline(true)
  await offline()
  await deleteDraft(a)
  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  await expect.poll(() => text(a), { timeout: 20_000 }).toBe('FirstLast')
  await restart?.()
  await b.context().setOffline(false)
}

for (const [who, user] of [['another person', 'other'], ['the same person in another tab', 'admin']] as const) {
  test(`keep mine after a Delete by ${who} seen on rejoining puts in only your own typing: the deleted draft's words never come back, and the words typed while away go in once`, async ({ site, open }) => {
    const [a, b] = [await open(site, { path: STATES, user }), await open(site, { path: STATES })]
    const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
    await draftWith(b, 'DR4567')
    await expect(editor(a)).toContainText('DR4567')
    await deletedWhileAway(a, b, () => typeAtEnd(b, ' mine4567', 40, 0))

    await expect(conflict(b)).toContainText(`Deleted by ${user}`, { timeout: 40_000 })
    const shown = [await text(b), (await conflict(b).getByRole('button').allTextContents()).map(name => name.trim())]
    await b.getByRole('button', { name: 'Keep mine' }).click()
    await expect.poll(() => Promise.all([text(a), text(b)]), { timeout: 20_000 }).toEqual(['First mine4567Last', 'First mine4567Last'])
    await expect.poll(stored, { timeout: 20_000 }).toContain('mine4567')
    expect([shown, count(await stored(), 'mine4567'), (await everyStored()).includes('DR4567'), errors]).toEqual([['FirstLast', ['Keep mine', 'Use theirs', 'Copy']], 1, false, []])
  })
}

test('keep mine after a Delete by another person, in a window whose typing never reached the server, which is cut at the lock and rejoins, puts in only its own typing: the deleted draft\'s words never come back', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: STATES, user: 'other' }), await open(site, { path: STATES, cuttable: true })]
  const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
  await draftWith(b, 'DR4567')
  await expect(editor(a)).toContainText('DR4567')
  networkOf(b).mute()
  await typeAtEnd(b, ' mine4567', 40, 0)
  networkOf(b).on()
  await deleteDraft(a)
  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  await expect.poll(() => text(a), { timeout: 20_000 }).toBe('FirstLast')

  await expect(conflict(b)).toContainText('Deleted by other', { timeout: 40_000 })
  const shown = [await text(b), (await conflict(b).getByRole('button').allTextContents()).map(name => name.trim())]
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect.poll(() => Promise.all([text(a), text(b)]), { timeout: 20_000 }).toEqual(['First mine4567Last', 'First mine4567Last'])
  await expect.poll(stored, { timeout: 20_000 }).toContain('mine4567')
  expect([shown, await stored(), (await everyStored()).includes('DR4567'), errors]).toEqual([['FirstLast', ['Keep mine', 'Use theirs', 'Copy']], '<p>First mine4567</p><p>Last</p>', false, []])
})

test('keep mine after a Delete by another person, chosen after the window reconnects while its message is open, puts in only its own typing beside what others typed since', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: STATES, user: 'other' }), await open(site, { path: STATES, cuttable: true })]
  const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
  await draftWith(b, 'DR4567')
  await expect(editor(a)).toContainText('DR4567')
  networkOf(b).mute()
  await typeAtEnd(b, ' mine4567', 40, 0)
  networkOf(b).on()
  await deleteDraft(a)
  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  await expect(conflict(b)).toContainText('Deleted by other', { timeout: 40_000 })

  networkOf(b).dropAfter('"type":"saved"')
  await typeAtEnd(a, ' theirs4567', 40, 1)
  await expect.poll(stored, { timeout: 20_000 }).toContain('theirs4567')
  await expect(conflict(b)).toContainText('Deleted by other')
  await b.waitForTimeout(3000)
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect.poll(stored, { timeout: 20_000 }).toContain('mine4567')
  await expect(conflict(b)).toBeHidden({ timeout: 20_000 })

  expect([await stored(), (await everyStored()).includes('DR4567'), errors]).toEqual(['<p>First mine4567</p><p>Last theirs4567</p>', false, []])
})

for (const answer of ['Use theirs', 'Keep mine'] as const) {
  test(`a Delete by another person that removes a connected window's words no save held, as when its first save met a change from outside, offers that window Keep mine for its own words, and ${answer} never brings the deleted draft back`, async ({ site, open }) => {
    const [a, b] = [await open(site, { path: STATES, user: 'other' }), await open(site, { path: STATES, cuttable: true })]
    const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
    await draftWith(b, 'DR4567')
    await expect(editor(a)).toContainText('DR4567')
    networkOf(b).holdNextAck(500, () => control({ outside: '<p>First</p><p>Last DR4567 outside</p>' }))
    await typeAtEnd(b, ' mine4567', 20, 0)
    await deleteDraft(a)
    await expect(version(a)).toHaveText('Live', { timeout: 20_000 })

    await expect(conflict(b)).toContainText('Deleted by other', { timeout: 20_000 })
    const buttons = (await conflict(b).getByRole('button').allTextContents()).map(name => name.trim())
    await b.getByRole('button', { name: answer }).click()
    await expect(conflict(b)).toHaveCount(0)
    if (answer === 'Use theirs') {
      await expect.poll(() => Promise.all([text(a), text(b)]), { timeout: 20_000 }).toEqual(['FirstLast', 'FirstLast'])
      const { log } = await control()
      expect([buttons, log.filter((line: string) => /PATCH html 412/.test(line)).length > 0, (await everyStored()).includes('DR4567'), errors]).toEqual([['Keep mine', 'Use theirs', 'Copy'], true, false, []])
      return
    }
    await expect.poll(async () => (await control()).texts['1'].draft?.html, { timeout: 20_000 }).toBe('<p>First mine4567</p><p>Last</p>')
    await typeAtEnd(b, ' later4567')
    await expect.poll(async () => (await control()).texts['1'].draft?.html, { timeout: 20_000 }).toBe('<p>First mine4567</p><p>Last later4567</p>')
    const { texts, log } = await control()
    expect([buttons, await text(a), await text(b), texts['1'].live.html, (await everyStored()).includes('DR4567'), log.filter((line: string) => /PATCH html 412/.test(line)).length > 0, await conflict(a).count(), errors]).toEqual([['Keep mine', 'Use theirs', 'Copy'], 'First mine4567Last later4567', 'First mine4567Last later4567', '<p>First</p><p>Last</p>', false, true, 0, []])
  })
}

test('keep mine after a Delete seen on rejoining, with some own typing in a paragraph the Delete removed, offers only Use theirs and Copy, and Use theirs leaves the live text with no draft', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
  await typeAtEnd(b, '', 0)
  await b.keyboard.press('Enter')
  await b.keyboard.type('Extra4567', { delay: 40 })
  await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(stored, { timeout: 20_000 }).toContain('Extra4567')
  await expect(editor(a)).toContainText('Extra4567')
  await deletedWhileAway(a, b, async () => {
    await typeAtEnd(b, ' mine4567', 40)
    await typeAtEnd(b, ' first4567', 40, 0)
  })

  await expect(conflict(b)).toContainText('Deleted by admin', { timeout: 40_000 })
  const buttons = (await conflict(b).getByRole('button').allTextContents()).map(name => name.trim())
  await conflict(b).getByRole('button', { name: 'Use theirs' }).click()
  await expect(conflict(b)).toHaveCount(0)
  await b.waitForTimeout(2_000)
  expect([buttons, await text(a), await text(b), (await control()).texts['1'].draft, (await everyStored()).includes('Extra4567'), errors]).toEqual([['Use theirs', 'Copy'], 'FirstLast', 'FirstLast', undefined, false, []])
})

test('keep mine after a Delete seen on rejoining a server started again since puts in only your own typing, so the deploy never brings back the deleted draft', async ({ site, open }) => {
  test.setTimeout(150_000)
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a, RESTARTED), ...problems(b, RESTARTED)]
  await draftWith(b, 'DR4567')
  await expect(editor(a)).toContainText('DR4567')
  await deletedWhileAway(a, b, () => typeAtEnd(b, ' mine4567', 40, 0), () => site.restart())

  await expect(conflict(b)).toContainText('Deleted by admin', { timeout: 60_000 })
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect.poll(() => Promise.all([text(a), text(b)]), { timeout: 45_000 }).toEqual(['First mine4567Last', 'First mine4567Last'])
  await expect.poll(stored, { timeout: 20_000 }).toContain('mine4567')
  expect([count(await stored(), 'mine4567'), (await everyStored()).includes('DR4567'), errors]).toEqual([1, false, []])
})

test('themes erase: a word typed then erased in a live text the API stores in another form than the editor writes is saved as its state alone, with no text written and no draft made', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: APART } }, set: { reword: 'none' } })
  const a = await open(site, { path: STATES })
  const errors = problems(a)
  const writes = async () => ((await control()).sites as string[]).filter(line => /^(PATCH|POST) /.test(line))
  await a.waitForTimeout(1_000)
  const before = (await writes()).length
  await typeAtEnd(a, ' gone', 0, 0)
  for (let key = 0; key < 5; key++) {
    await a.keyboard.press('Backspace')
  }
  await expect(editor(a)).not.toContainText('gone')
  await expect.poll(async () => (await writes()).length, { timeout: 10_000 }).toBeGreaterThan(before)
  await a.waitForTimeout(1_000)

  const { texts, live } = await control()
  expect([(await writes()).slice(before).map(line => line.split(' ').slice(0, 2).join(' ')), texts['1'].draft, live.html, await version(a).textContent(), errors]).toEqual([['PATCH state'], undefined, APART, 'Live', []])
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

for (const change of ['another window typed', 'another window published it', 'another window deleted its draft']) {
  test(`sbp reselect: clicking back into a text deselected while ${change}, and typing at once while the API is slow, keeps every key, once and in order, where the click put the caret`, async ({ site, open }) => {
    const [a, b] = [await open(site, { path: `${STATES}&clickselect` }), await open(site, { path: STATES })]
    const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
    await draftWith(a, 'warm')
    await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })
    await done(a)
    await expect(editor(a)).toHaveCount(0)
    change.includes('published') && await publishNow(b)
    change.includes('deleted') && await deleteDraft(b)
    await expect(version(b)).toHaveText(change.includes('typed') ? 'Draft' : 'Live', { timeout: 20_000 })
    await typeAtEnd(b, ' bravo')
    await expect.poll(() => text(a), { timeout: 20_000 }).toContain('bravo')
    await control({ set: { delay: 700 } })
    const first = (await a.locator('.ProseMirror p').first().boundingBox())!
    await a.mouse.click(first.x + 2, first.y + first.height / 2)
    await a.keyboard.type('sbp1 sbp2 sbp3 ', { delay: 40 })
    await control({ set: { delay: 0 } })

    const kept = ['sbp1', 'sbp2', 'sbp3']
    await expect.poll(async () => plain(await stored()), { timeout: 20_000 }).toContain('sbp3')
    const shown = await text(a)
    expect([shown.startsWith('sbp1 sbp2 sbp3 First'), plain(await stored()).startsWith('sbp1 sbp2 sbp3 First'), counted(shown, kept), errors]).toEqual([true, true, [1, 1, 1], []])
  })
}

test('template lock survives reload: a fresh window opened after a draft was deleted and its window closed types at its first try, within 5 s of being ready, and that first key lands in the new draft', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  await draftWith(a, 'lockprobe')
  await deleteDraft(a)
  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  await done(a)
  await a.context().close()
  const b = await open(site, { path: STATES })
  const ready = Date.now()
  await typeAtEnd(b, 'z', 20)

  await expect(editor(b)).toContainText('Lastz', { timeout: 5_000 })
  expect(Date.now() - ready).toBeLessThan(5_000)
  await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(async () => (await control()).draft?.html, { timeout: 20_000 }).toBe('<p>First</p><p>Lastz</p>')
  expect((await control()).live.html).toBe(START)
})

test('the pause while the first save makes the draft is under 2 s for every key, from pressing it to seeing it', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  await expect(version(a)).toHaveText('Live')
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  const states = await watch(a)
  const keys = '1234567890abcdefghij'
  const pressed: number[] = []
  for (const key of keys) {
    pressed.push(Date.now())
    await a.keyboard.type(key)
    await a.waitForTimeout(100)
  }
  await expect(editor(a)).toContainText(`Last${keys}`, { timeout: 5_000 })
  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })

  const seen = await states()
  const shownAfter = [...keys].map((_, index) => seen.find(state => state.text.includes(`Last${keys.slice(0, index + 1)}`))!.t - pressed[index]!)
  await expect.poll(async () => (await control()).draft?.html, { timeout: 20_000 }).toBe(`<p>First</p><p>Last${keys}</p>`)
  expect(shownAfter.filter(waited => waited >= 2_000)).toEqual([])
})

test('a draft made in another tab becomes the text everyone edits, and words typed meanwhile are stored or shown in the conflict message, where Keep mine stores them', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  await expect(version(a)).toHaveText('Live')
  await fetch(`${API}/_api/component/html_contents/1`, { method: 'PATCH', headers: { 'cookie': 'user=third', 'accept': 'application/ld+json', 'content-type': 'application/merge-patch+json' }, body: JSON.stringify({ html: '<p>First</p><p>Last</p><p>Other tab</p>' }) })
  await typeAtEnd(a, ' mine', 40, 1)

  await expect.poll(async () => (await control()).draft?.html?.includes('Last mine') || await conflict(a).isVisible(), { timeout: 20_000 }).toBe(true)
  if (await conflict(a).isVisible()) {
    await expect(conflict(a)).toContainText('mine')
    await a.getByRole('button', { name: 'Keep mine' }).click()
  }
  await expect.poll(async () => (await control()).draft?.html, { timeout: 20_000 }).toContain('<p>Last mine</p>')
  await expect(version(a)).toHaveText('Draft')
  await expectEditable(a)
  expect((await control()).live.html).toBe(START)
})

test('a window on a draft published elsewhere, whose page never hears of it, goes on into a new draft with what it typed after, asking nothing', async ({ site, open }) => {
  const a = await open(site, { path: `${STATES}&static` })
  await draftWith(a, 'drafted')
  await control({ publish: true })
  await typeAtEnd(a, ' after')

  await expect.poll(async () => (await control()).draft?.html, { timeout: 20_000 }).toBe('<p>First</p><p>Last drafted after</p>')
  expect([await conflict(a).count(), await text(a), (await control()).live.html]).toEqual([0, 'FirstLast drafted after', '<p>First</p><p>Last drafted</p>'])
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

test('tryCWA round 14: one window publishing while both type, keystroke by keystroke, keeps each typist\'s words whole, asking nobody anything, once and in their order in either window and the store, split only by the other\'s run typed at once at the same spot, and never takes the other\'s cursor', async ({ site, open }) => {
  test.setTimeout(180_000)
  await control({ reset: { drafts: true, live: { html: TOPIC } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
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
        await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
        const clicked = Date.now()
        await a.locator('.ProseMirror li').last().click()
        await expectEditable(a, 2_000)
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
  const kept = await stored()
  const missing = [placed(kept, typedA, typedB), placed(kept, typedB, typedA)].sort((x, y) => x.length - y.length)[0]!.join(' ')
  const wiped = Object.entries(keys).filter(([word, got]) => got.some(Boolean) && missing.includes(`${word} 0 times`)).map(([word]) => word)
  expect([wiped, away, editableAfter >= 0, errors]).toEqual([[], [], true, []])
  await expect(fieldState(a)).not.toContainText('error')
  await expect(fieldState(b)).not.toContainText('error')
  expect([await conflict(a).count(), await conflict(b).count()]).toEqual([0, 0])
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

test('module hand-off 1: every save of a co-edited text writes its HTML and shared state in one write, and a server killed just after typing leaves the two agreeing', async ({ site, open }) => {
  const a = await open(site)
  await typeAtEnd(a, ' one')
  await expect.poll(stored, { timeout: 20_000 }).toContain('one')
  await typeAtEnd(a, ' two')
  await expect.poll(stored, { timeout: 20_000 }).toContain('two')
  await typeAtEnd(a, ' three', 10)
  await site.stop('SIGKILL')

  const { writes, rows } = await control()
  const saves = writes.filter((write: { method: string, html?: string }) => write.method === 'PATCH' && write.html !== undefined)
  expect([saves.length >= 2, saves.filter((write: { states: boolean }) => !write.states)]).toEqual([true, []])
  expect(rows.map(({ row }: { row?: { htmlHash: string, forVersion: number } }) => [row?.htmlHash, row?.forVersion])).toEqual(rows.map(({ html, version }: { html: string, version: number }) => [hashText(html).toString(36), version]))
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

test.describe('the publish lock in the publishing window', () => {
  test('a window that Publishes shows the lock while it runs, and no notice after', async ({ site, open }) => {
    const a = await open(site, { path: STATES })
    await draftWith(a, 'mine')
    await holdActions(a)
    await publishNow(a)
    await expect(held(a)).toBeVisible({ timeout: 10_000 })
    await releaseActions(a)

    await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
    await expect(held(a)).toHaveCount(0)
    await expect(outcome(a)).toHaveText('publish done')
    await expect(notice(a)).toHaveCount(0)
  })
})

test('Done, then Publish with no editor open, publishes the last words typed', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  await draftWith(a, 'first')
  await typeAtEnd(a, ' last1 last2', 20)
  await done(a)
  await publishNow(a)

  await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
  const { live, draft, published } = await control()
  expect([plain(live.html), draft, published]).toEqual(['First Last first last1 last2', undefined, 1])
})

test('Move to Trash closes the editor and saves its typing at once, with no lock in any window', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: STATES }), await open(site)]
  await draftWith(a, 'first')
  await expect.poll(() => text(b), { timeout: 10_000 }).toContain('first')
  const seen = await watch(b)
  await typeAtEnd(a, ' trashed1', 20)
  await a.getByRole('button', { name: 'Move to Trash' }).click()
  const clicked = Date.now()

  await expect(editor(a)).toHaveCount(0)
  await expect.poll(stored, { timeout: 5_000 }).toContain('trashed1')
  const savedIn = Date.now() - clicked
  await expect(outcome(a)).toHaveText('delete done')
  expect([savedIn < 1_500, (await seen()).filter(state => !state.editable || state.notices)]).toEqual([true, []])
})

test('signing out mid-typing stores the typing before signing out', async ({ site, open }) => {
  const a = await open(site)
  await typeAtEnd(a, ' bye1 bye2', 20)
  await a.getByRole('button', { name: 'Sign out' }).click()

  await expect.poll(async () => (await control()).log, { timeout: 20_000 }).toContain('LOGOUT admin')
  const { writes } = await control()
  const left = writes.findIndex((write: { method: string }) => write.method === 'LOGOUT')
  const saved = writes.findIndex((write: { html?: string }) => write.html?.includes('bye2'))
  expect([saved >= 0, saved < left]).toEqual([true, true])
})

test('touch: the text panel stays open across a publish made in another window', async ({ site, open, browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  await context.addCookies([{ name: 'user', value: 'admin', url: site.origin }])
  const touch = await context.newPage()
  await touch.goto(`${site.origin}${STATES}&panel`)
  await expect(editor(touch)).toBeVisible({ timeout: 20_000 })
  const publisher = await open(site, { path: STATES })
  await draftWith(publisher, 'touched')
  await touch.locator('.ProseMirror p').last().tap()
  const panel = touch.locator('[data-cwa-tiptap-panel]')
  await expect(panel).toBeVisible({ timeout: 10_000 })
  await touch.evaluate(() => {
    const seen = window as unknown as { panelGone: boolean }
    seen.panelGone = false
    new MutationObserver(() => document.querySelector('[data-cwa-tiptap-panel]') || (seen.panelGone = true)).observe(document.body, { subtree: true, childList: true })
  })
  await publishNow(publisher)

  await expect(outcome(publisher)).toHaveText('publish done', { timeout: 20_000 })
  await expect(version(touch)).toHaveText('Live', { timeout: 20_000 })
  await expect(panel).toBeVisible()
  expect(await touch.evaluate(() => (window as unknown as { panelGone: boolean }).panelGone)).toBe(false)
  await context.close()
})

async function typeEach(page: Page, words: string[], typed: { count: number }) {
  for (const word of words) {
    await page.keyboard.type(` ${word}`, { delay: 30 })
    typed.count++
    await page.waitForTimeout(120)
  }
}

const tokens = (letter: string) => Array.from({ length: 30 }, (_, index) => `${letter}${String(index).padStart(2, '0')}z`)
const once = async (words: string[]) => counted(plain(await stored()), words)

test('sbp publish: keys the publisher types while their own Publish runs, which deselects their text once the API has published it, are all stored once and in order, and the text is then read-only', async ({ site, open }) => {
  const a = await open(site, { path: `${STATES}&publishdeselects` })
  const errors = problems(a)
  await draftWith(a, 'warm')
  const words = tokens('p')
  const typed = { count: 0 }
  const typing = typeEach(a, words, typed)
  await expect(editor(a)).toContainText('p05z')
  await holdActions(a)
  await a.evaluate(() => void (window as unknown as { publish: () => Promise<void> }).publish())
  await expect(held(a)).toBeVisible({ timeout: 10_000 })
  const lockedAt = typed.count
  await expect.poll(() => typed.count, { timeout: 10_000 }).toBeGreaterThan(lockedAt + 4)
  await releaseActions(a)
  await typing

  const kept = words.slice(0, lockedAt + 4)
  await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
  await expect.poll(() => once(kept), { timeout: 20_000 }).toEqual(kept.map(() => 1))
  expect([inOrder(plain(await stored()), kept.map(word => ` ${word}`)), await field(a).getAttribute('contenteditable'), errors]).toEqual([[], 'false', []])
})

const SBP_DELETE = {
  'Keep mine': 'Keep mine stores each once in a new draft',
  'Use theirs': 'Use theirs leaves no draft and the live text',
  'Keep mine after the deleter typed': 'the words the deleter types after it are saved into a new draft, and Keep mine puts the keys onto that draft, so each person\'s words are in it once',
}

for (const answer of Object.keys(SBP_DELETE) as (keyof typeof SBP_DELETE)[]) {
  test(`sbp delete, ${answer}: keys pressed in a window while another deletes its draft of a live text the API stores in another form than the editor writes, which deselects it once the API has deleted it, are shown to it in the conflict message with "Deleted by admin", with no draft made and nothing written to the live text, and ${SBP_DELETE[answer]}`, async ({ site, open }) => {
    await control({ reset: { drafts: true, live: { html: APART } }, set: { reword: 'none' } })
    const [a, b] = [await open(site, { path: `${STATES}&removaldeselects` }), await open(site, { path: STATES })]
    const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
    await draftWith(b, 'warm')
    await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
    await typeAtEnd(a, ' go')
    await expect.poll(stored, { timeout: 20_000 }).toContain(' go')
    await holdActions(b)
    await deleteDraft(b)
    await expect(held(a)).toBeVisible({ timeout: 10_000 })
    const during = ['d01z', 'd02z', 'd03z']
    await a.keyboard.type(during.map(word => ` ${word}`).join(''), { delay: 40 })
    await releaseActions(b)

    await expect(conflict(a)).toBeVisible({ timeout: 20_000 })
    await expect(conflict(a)).toContainText('Deleted by admin')
    await a.waitForTimeout(2_000)
    const { texts: before, log } = await control()
    const asked = [before['1'].draft, counted(await text(a), during), textWritesAfterDelete(log)]
    const after = answer === 'Keep mine after the deleter typed' ? ['b01z', 'b02z', 'b03z'] : []
    if (after.length) {
      await typeAtEnd(b, after.map(word => ` ${word}`).join(''), 40, 0)
      await expect.poll(() => once(after), { timeout: 20_000 }).toEqual(after.map(() => 1))
    }
    await a.getByRole('button', { name: answer === 'Use theirs' ? 'Use theirs' : 'Keep mine' }).click()

    if (answer !== 'Use theirs') {
      await expect.poll(async () => (await control()).texts['1'].draft !== undefined, { timeout: 20_000 }).toBe(true)
      await expect.poll(() => once([...during, ...after]), { timeout: 20_000 }).toEqual([...during, ...after].map(() => 1))
      await a.waitForTimeout(2_000)
      expect([asked, counted(plain(await stored()), [...during, ...after, 'warm', 'go']), counted(await text(b), [...during, ...after]), inOrder(plain(await stored()), during), await conflict(a).count(), errors]).toEqual([[undefined, [0, 0, 0], []], [...during, ...after].map(() => 1).concat([0, 0]), [...during, ...after].map(() => 1), [], 0, []])
      return
    }
    await a.waitForTimeout(3_000)
    const { texts, live, log: final } = await control()
    expect([asked, texts['1'].draft, live.html, counted(await everyStored(), during), textWritesAfterDelete(final), await conflict(a).count(), errors]).toEqual([[undefined, [0, 0, 0], []], undefined, APART, [0, 0, 0], [], 0, []])
  })
}

test('sbp delete, Keep mine after the deleter typed at the held caret: keys held at a caret while another window deletes its draft can go after a word the deleter then types at that caret starting with the letter after it, so after Keep mine each person\'s words are whole, once each', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: APART } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: `${STATES}&removaldeselects` }), await open(site, { path: STATES })]
  const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
  await draftWith(b, 'warm')
  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
  await typeAtEnd(a, ' go')
  await expect.poll(stored, { timeout: 20_000 }).toContain(' go')
  await a.keyboard.press('Home')
  await a.keyboard.press('ArrowRight')
  await holdActions(b)
  await deleteDraft(b)
  await expect(held(a)).toBeVisible({ timeout: 10_000 })
  const during = ['d01z', 'd02z', 'd03z']
  await a.keyboard.type(during.map(word => ` ${word}`).join(''), { delay: 40 })
  await releaseActions(b)
  await expect(conflict(a)).toBeVisible({ timeout: 20_000 })
  await b.locator('.ProseMirror p').last().click()
  await b.keyboard.press('Home')
  await b.keyboard.press('ArrowRight')
  await b.keyboard.type('qa01z', { delay: 40 })
  await expect.poll(stored, { timeout: 20_000 }).toContain('qa01z')
  await a.getByRole('button', { name: 'Keep mine' }).click()

  const words = [...during.map(word => ` ${word}`), 'qa01z']
  const onceEach = words.map(() => 1)
  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(onceEach)
  await a.waitForTimeout(2_000)
  expect([plain(await stored()), counted(await text(a), words), counted(await text(b), words), await conflict(a).count(), errors]).toEqual(['First line Lqa01zast d01z d02z d03z', onceEach, onceEach, 0, []])
})

const OWN_DROPS = [['it says the Delete is done', '"type":"done"', false], ['it is told to go', '"type":"go"', true]] as const

for (const [when, passed, first] of OWN_DROPS) {
  test(`sbp delete, own after a drop: keys the deleter types while its own Delete runs, its connection dropping once ${when}, go into the live text and are stored once each, with no conflict message and no notice, while another tab keeps the text open`, async ({ site, open }) => {
    const [a, b] = [await open(site, { path: STATES, cuttable: true }), await open(site, { path: STATES })]
    const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
    await draftWith(b, 'warm')
    await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
    const states = await watch(a)
    first && networkOf(a).dropAfter(passed)
    await holdActions(a)
    await deleteDraft(a)
    await expect(held(a)).toBeVisible({ timeout: 10_000 })
    const during = ['d01z', 'd02z', 'd03z']
    await typeAtEnd(a, during.map(word => ` ${word}`).join(''))
    first || networkOf(a).dropAfter(passed)
    await releaseActions(a)

    await expect.poll(() => once(during), { timeout: 20_000 }).toEqual(during.map(() => 1))
    await a.waitForTimeout(2_000)
    const seen = await states()
    expect([seen.some(state => state.conflict), seen.filter(state => /(Deleted|Published|Restored) by/.test(state.notices)).length, plain(await stored()).includes('warm'), inOrder(plain(await stored()), during), await conflict(a).count(), errors]).toEqual([false, 0, false, [], 0, []])
  })
}

for (const answer of ['Keep mine', 'Use theirs'] as const) {
  test(`sbp delete while selected, ${answer}: a window whose text stays selected through another's Delete of its draft, its editor moving to the live text, is not editable and not focused while the conflict message shows, so no key pressed then seems taken, still shows the other's typing with no caret of its own there, and after ${answer} the words it types straight away, without clicking back in, land in the text and the store once each and in order`, async ({ site, open }) => {
    await control({ reset: { drafts: true, live: { html: APART } }, set: { reword: 'none' } })
    const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
    const errors = [...problems(a, DELETED_DRAFT), ...problems(b, DELETED_DRAFT)]
    await draftWith(b, 'warm')
    await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
    await typeAtEnd(a, ' go')
    await expect.poll(stored, { timeout: 20_000 }).toContain(' go')
    await holdActions(b)
    await deleteDraft(b)
    await expect(held(a)).toBeVisible({ timeout: 10_000 })
    const during = ['d01z', 'd02z', 'd03z']
    await a.keyboard.type(during.map(word => ` ${word}`).join(''), { delay: 40 })
    await releaseActions(b)
    await expect(conflict(a)).toBeVisible({ timeout: 20_000 })
    await expect(conflict(a)).toContainText('Deleted by admin')

    const whileShown = [await field(a).getAttribute('contenteditable'), await field(a).evaluate(text => text.contains(document.activeElement))]
    const meanwhile = ['m01z', 'm02z', 'm03z']
    await a.keyboard.type(meanwhile.map(word => ` ${word}`).join(''), { delay: 40 })
    const theirs = ['b01z', 'b02z', 'b03z']
    await typeAtEnd(b, theirs.map(word => ` ${word}`).join(''), 40, 0)
    await expect.poll(async () => counted(await text(a), theirs), { timeout: 20_000 }).toEqual([1, 1, 1])
    await expect(b.locator('.cwa-tiptap-caret')).toHaveCount(0, { timeout: 10_000 })
    await a.waitForTimeout(2_000)
    const typedMeanwhile = [counted(await text(a), meanwhile), counted(await everyStored(), meanwhile)]
    await a.getByRole('button', { name: answer }).click()
    await expect(conflict(a)).toHaveCount(0, { timeout: 20_000 })
    const after = ['a01z', 'a02z', 'a03z']
    await a.keyboard.type(after.map(word => ` ${word}`).join(''), { delay: 40 })

    const landed = [...(answer === 'Keep mine' ? during : []), ...theirs, ...after]
    await expect.poll(() => once(landed), { timeout: 20_000 }).toEqual(landed.map(() => 1))
    await a.waitForTimeout(2_000)
    const words = [...during, ...meanwhile, ...theirs, ...after]
    const onceEach = words.map(word => landed.includes(word) ? 1 : 0)
    expect([whileShown, typedMeanwhile, counted(plain(await stored()), words), counted(await text(a), words), counted(await text(b), words), inOrder(plain(await stored()), after.map(word => ` ${word}`)), await conflict(a).count(), errors]).toEqual([['false', false], [[0, 0, 0], [0, 0, 0]], onceEach, onceEach, onceEach, [], 0, []])
  })
}

test('sbp restore: a restore from a window whose editor on the text has closed, while the same admin types in another window, saves the typist\'s words first, says "Restored by admin", asks nothing, and every key pressed during and after it is stored once', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  await draftWith(a, 'warm')
  await expect.poll(() => text(b), { timeout: 20_000 }).toContain('warm')
  await done(a)
  await expect(editor(a)).toHaveCount(0)
  await typeAtEnd(b, ' go')
  const words = tokens('r')
  const typed = { count: 0 }
  const typing = typeEach(b, words, typed)
  await expect(editor(b)).toContainText('r05z')
  await holdActions(a)
  await restore(a, '<p>Restored text</p>')
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  const lockedAt = typed.count
  await expect.poll(() => typed.count, { timeout: 10_000 }).toBeGreaterThan(lockedAt + 4)
  await releaseActions(a)
  await typing

  const after = words.slice(lockedAt + 1)
  await expect(outcome(a)).toHaveText('restore done', { timeout: 20_000 })
  await expect(notice(b)).toHaveText('Restored by admin', { timeout: 20_000 })
  await expect.poll(() => once(after), { timeout: 20_000 }).toEqual(after.map(() => 1))
  const { writes } = await control()
  const restoredAt = writes.findIndex((write: { html?: string }) => write.html === '<p>Restored text</p>')
  const saved = plain(String(writes.slice(0, restoredAt).filter((write: { html?: string }) => write.html).at(-1)?.html))
  const before = words.slice(0, lockedAt - 1)
  expect([before.filter(word => !saved.includes(word)), plain(await stored()).includes('Restored text'), await conflict(b).count(), errors]).toEqual([[], true, 0, []])
})

const LONG = '<p>The quick brown fox jumps over the lazy dog while the farmer counts his sheep in the valley below the old stone bridge.</p><p>Every morning the baker opens her shop at six and sells warm bread to the people walking past on their way to the station.</p>'
const shownText = (html: string) => html.replace(/<[^>]+>/g, '')

async function watchLock(page: Page) {
  await page.evaluate((locked) => {
    const seen = window as unknown as { keys: number, lock: { at: number, until?: number } | undefined }
    seen.keys = 0
    window.addEventListener('keydown', () => seen.keys++, true)
    new MutationObserver(() => {
      const shown = [...document.querySelectorAll('[role="status"]')].some(status => status.textContent?.includes(locked))
      shown && !seen.lock && (seen.lock = { at: seen.keys })
      !shown && seen.lock && seen.lock.until === undefined && (seen.lock.until = seen.keys)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  }, LOCKED)
  return () => page.evaluate(() => (window as unknown as { lock?: { at: number, until?: number } }).lock)
}

test('sbp restore caret: keys another person types at the end of the text while a Restore runs all land in order at the end of the restored text, never inside a word earlier in it, those held by the lock at the unlock, and both windows and the store agree character for character', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: LONG } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: STATES }), await open(site, { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  await a.waitForTimeout(1_000)
  const earlier = await stored()
  await typeAtEnd(b, ' BEFORERESTORE')
  await expect.poll(stored, { timeout: 20_000 }).toContain('BEFORERESTORE')
  await expect.poll(() => text(a), { timeout: 20_000 }).toContain('BEFORERESTORE')
  const lock = await watchLock(b)
  const typed = ' RW1 RW2 RW3 RW4 RW5 RW6 RW7 RW8'
  const typing = (async () => {
    for (const key of typed) {
      await b.keyboard.type(key)
      await b.waitForTimeout(150)
    }
  })()
  await a.waitForTimeout(1_000)
  await holdActions(a)
  await restore(a, earlier)
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  await a.waitForTimeout(1_000)
  await releaseActions(a)
  await typing

  await expect(outcome(a)).toHaveText('restore done', { timeout: 20_000 })
  await expect(notice(b)).toHaveText('Restored by admin', { timeout: 20_000 })
  const restored = shownText(earlier)
  const after = (found: string) => found.startsWith(restored) ? found.slice(restored.length) : `NOT AT THE END: ${found}`
  await expect.poll(async () => shownText(await stored()), { timeout: 20_000 }).toMatch(/RW8$/)
  await b.waitForTimeout(2_000)
  const { writes } = await control()
  const restoredAt = writes.findIndex((write: { html?: string }) => write.html === earlier)
  const saved = shownText(String(writes.slice(0, restoredAt).filter((write: { html?: string }) => write.html).at(-1)?.html))
  const savedFirst = saved.slice(saved.indexOf('BEFORERESTORE') + 'BEFORERESTORE'.length)
  const final = shownText(await stored())
  const locked = await lock()
  expect([savedFirst + after(final), await text(a), await text(b), !!locked && savedFirst.length <= locked.at && locked.at < (locked.until ?? 0), await conflict(b).count(), errors]).toEqual([typed, final, final, true, 0, []])
})

test('sbp keep mine: keys held while a change from outside that removed their paragraph runs are in the conflict message with why, Keep mine then offers only Use theirs and Copy, and Use theirs closes the message for good with no failed save', async ({ site, open }) => {
  const b = await open(site, { path: STATES })
  const errors = problems(b)
  await draftWith(b, 'warm')
  await typeAtEnd(b, ' go')
  const words = tokens('k')
  const typed = { count: 0 }
  const typing = typeEach(b, words, typed)
  await expect(editor(b)).toContainText('k03z')
  await control({ set: { delay: 600 } })
  await control({ outside: '<p>Written by the API</p>' })
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  const lockedAt = typed.count
  await expect(conflict(b)).toBeVisible({ timeout: 20_000 })
  const shownAt = typed.count
  await control({ set: { delay: 0 } })
  await typing
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect(copyOnly(b)).toBeVisible()
  await expect(conflict(b)).toContainText('Changed outside the editor')
  const buttons = (await conflict(b).getByRole('button').allTextContents()).map(name => name.trim())
  const copy = await copied(b)
  await b.getByRole('button', { name: 'Use theirs' }).click()

  await b.waitForTimeout(3_000)
  const heldKeys = words.slice(lockedAt, shownAt)
  expect([shownAt > lockedAt, buttons, counted(copy, heldKeys), await text(b), await stored(), await conflict(b).count(), await fieldState(b).textContent(), errors]).toEqual([true, ['Use theirs', 'Copy'], heldKeys.map(() => 1), 'Written by the API', '<p>Written by the API</p>', 0, expect.not.stringContaining('error'), []])
  await expectEditable(b)
})

test('themes publish with Edit live left on: the publisher typing after its own Publish, its first save making the draft, keeps one editor with the focus and every word once each and in order in the editor and the store', async ({ site, open }) => {
  const a = await open(site, { path: `${STATES}&site` })
  const errors = problems(a)
  await draftWith(a, 'warm')
  await publishNow(a)
  await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
  await expect(version(a)).toHaveText('Live', { timeout: 20_000 })
  await a.evaluate(() => (window as unknown as { editLive: (on: boolean) => void }).editLive(true))
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  const built = await field(a).evaluateHandle(dom => dom)
  const words = Array.from({ length: 10 }, (_, index) => `e${index}z`)

  for (const word of words) {
    await a.keyboard.type(` ${word}`, { delay: 30 })
    await a.waitForTimeout(150)
  }

  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
  const shown = await text(a)
  await expect(fieldState(a)).not.toContainText('error')
  expect([counted(shown, words), inOrder(shown, words), await built.evaluate(dom => dom.isConnected && dom.contains(document.activeElement)), errors]).toEqual([words.map(() => 1), [], true, []])
})

test('themes publish remount: a site remounting the field as its own Publish moves it from the draft to the live version, the publisher clicking back into the text and typing across it, keeps every word once each and in order in both windows and the store, with the focus back in it', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: `${STATES}&site&remountonlive` }), await open(site, { path: `${STATES}&site` })]
  const errors = [...problems(a), ...problems(b)]
  await draftWith(a, 'warm')
  const words = Array.from({ length: 15 }, (_, index) => `r${String(index).padStart(2, '0')}z`)
  await control({ set: { delay: 1500 } })

  await publishNow(a)
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  const before = await field(a).evaluateHandle(dom => dom)
  for (const word of words) {
    await a.keyboard.type(` ${word}`, { delay: 30 })
    await a.waitForTimeout(150)
  }
  await control({ set: { delay: 0 } })

  await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
  await expect.poll(async () => counted(await text(b), words), { timeout: 10_000 }).toEqual(words.map(() => 1))
  const shown = await text(a)
  await expect(fieldState(a)).not.toContainText('error')
  expect([await before.evaluate(dom => dom.isConnected), counted(shown, words), inOrder(shown, words), inOrder(plain(await stored()), words), await field(a).evaluate(dom => dom.contains(document.activeElement)), errors]).toEqual([false, words.map(() => 1), [], [], true, []])
})

test('themes publish gap: a site taking the field off the page as its own Publish moves it to the live version and putting it back 400 ms later, alone and not editable for 1.1 s before it joins, the bar taking the empty focus meanwhile, the publisher having clicked back into the text 50 ms before and typing across the gap, keeps every word once each and in order in both windows and the store, with the focus back in it', async ({ site, open }) => {
  const [a, b] = [await open(site, { path: `${STATES}&site&gaponlive` }), await open(site, { path: `${STATES}&site` })]
  const errors = [...problems(a), ...problems(b)]
  await draftWith(a, 'warm')
  const words = Array.from({ length: 15 }, (_, index) => `g${String(index).padStart(2, '0')}z`)
  const sent = { at: 0, slowIds: false }
  await a.route('**/html_contents/**', (route) => {
    route.request().method() === 'PATCH' && route.request().postData()?.includes('publishedAt') && (sent.at = Date.now())
    return route.fallback()
  })
  await a.route(/\/id$/, async (route) => {
    sent.slowIds && route.request().method() === 'POST' && await a.waitForTimeout(1100)
    return route.fallback()
  })
  await control({ set: { delay: 1500 } })

  await publishNow(a)
  await expect.poll(() => sent.at, { timeout: 10_000 }).toBeGreaterThan(0)
  await a.waitForTimeout(Math.max(0, sent.at + 1450 - Date.now()))
  sent.slowIds = true
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  for (const word of words) {
    await a.keyboard.type(` ${word}`, { delay: 30 })
    await a.waitForTimeout(150)
  }
  await control({ set: { delay: 0 } })

  await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
  await expect.poll(async () => counted(await text(b), words), { timeout: 10_000 }).toEqual(words.map(() => 1))
  const shown = await text(a)
  await expect(fieldState(a)).not.toContainText('error')
  expect([counted(shown, words), inOrder(shown, words), inOrder(plain(await stored()), words), await field(a).evaluate(dom => dom.contains(document.activeElement)), errors]).toEqual([words.map(() => 1), [], [], true, []])
})

async function slowEditorIds(page: Page, slow = () => true) {
  const ids = { asked: 0, answered: 0 }
  page.on('response', response => /\/id$/.test(response.url()) && ids.answered++)
  await page.route(/\/id$/, async (route) => {
    const asking = route.request().method() === 'POST'
    ids.asked += asking ? 1 : 0
    asking && slow() && await page.waitForTimeout(1100)
    return route.fallback()
  })
  return () => ids.asked > ids.answered
}

async function clickAndType(page: Page, words: string[], joining: () => boolean) {
  await page.locator('.ProseMirror p').last().click()
  const early = joining()
  await page.keyboard.press('End')
  for (const word of words) {
    await page.keyboard.type(` ${word}`, { delay: 30 })
    await page.waitForTimeout(150)
  }
  return early
}

test('themes pre-join: a click into the text of a page just loaded, before its editor has joined, and typing at once, keeps every word once each and in order where clicked, with the focus', async ({ site, open }) => {
  const a = await open(site, { path: `${STATES}&site` })
  const errors = problems(a)
  const joining = await slowEditorIds(a)
  const words = Array.from({ length: 10 }, (_, index) => `j${index}z`)

  await a.reload()
  await expect(a.locator('.ProseMirror')).toHaveCount(1, { timeout: 10_000 })
  const early = await clickAndType(a, words, joining)

  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
  const shown = await text(a)
  expect([early, counted(shown, words), inOrder(shown, words), shown.startsWith('FirstLast j0z'), await field(a).evaluate(dom => dom.contains(document.activeElement)), errors]).toEqual([true, words.map(() => 1), [], true, true, []])
})

test('themes pre-join deselect: a click into the text of a page just loaded, typing at once and Deselect before its editor has joined, stores every word once each and in order where clicked, and leaves the field read-only', async ({ site, open }) => {
  const a = await open(site, { path: STATES })
  const errors = problems(a)
  const joining = await slowEditorIds(a)
  const words = Array.from({ length: 2 }, (_, index) => `d${index}z`)

  await a.reload()
  await expect(a.locator('.ProseMirror')).toHaveCount(1, { timeout: 10_000 })
  const early = await clickAndType(a, words, joining)
  const stillJoining = joining()
  await a.getByRole('button', { name: 'Deselect' }).click()

  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
  const kept = plain(await stored())
  expect([early, stillJoining, inOrder(kept, words), kept.includes('Last d0z'), await a.locator('.ProseMirror').getAttribute('contenteditable'), errors]).toEqual([true, true, [], true, 'false', []])
})

test('themes plain load: Edit, then a click into the text that selects its component, before its editor has joined, and End and typing at once, keeps every word once each and in order where clicked, with the focus', async ({ site, open }) => {
  const a = await open(site, { path: `${STATES}&site&selectonclick`, ready: false })
  const errors = problems(a)
  const joining = await slowEditorIds(a)
  const words = Array.from({ length: 15 }, (_, index) => `p${String(index).padStart(2, '0')}z`)

  await a.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(a.locator('.ProseMirror p').first()).toBeVisible({ timeout: 20_000 })
  await a.locator('.ProseMirror p').first().click({ force: true })
  const early = joining()
  await a.keyboard.press('End')
  for (const word of words) {
    await a.keyboard.type(` ${word}`, { delay: 30 })
    await a.waitForTimeout(150)
  }

  await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
  const shown = await text(a)
  expect([early, counted(shown, words), inOrder(shown, words), shown.startsWith('First p00z'), await field(a).evaluate(dom => dom.contains(document.activeElement)), errors]).toEqual([true, words.map(() => 1), [], true, true, []])
})

for (const before of ['from the Publish button', 'typing into the text as the Publish lands']) {
  test(`themes pre-join remount, ${before}: a click into the text put back after its own Publish, before its editor has joined, and typing at once, keeps every word once each and in order in both windows and the store, with the focus`, async ({ site, open }) => {
    const [a, b] = [await open(site, { path: `${STATES}&site&gaponlive` }), await open(site, { path: `${STATES}&site` })]
    const errors = [...problems(a), ...problems(b)]
    await draftWith(a, 'warm')
    const typing = before.includes('typing')
    const sent = { at: 0, slowIds: !typing }
    await a.route('**/html_contents/**', (route) => {
      route.request().method() === 'PATCH' && route.request().postData()?.includes('publishedAt') && (sent.at = Date.now())
      return route.fallback()
    })
    const joining = await slowEditorIds(a, () => sent.slowIds)
    const words = Array.from({ length: 12 }, (_, index) => `k${String(index).padStart(2, '0')}z`)
    typing && await control({ set: { delay: 1500 } })
    await a.evaluate(() => document.querySelector('.ProseMirror')!.setAttribute('data-before', ''))

    await publishNow(a)
    if (typing) {
      await expect.poll(() => sent.at, { timeout: 10_000 }).toBeGreaterThan(0)
      await a.waitForTimeout(Math.max(0, sent.at + 1450 - Date.now()))
      sent.slowIds = true
      await a.locator('.ProseMirror p').last().click()
      await a.keyboard.press('End')
      for (const word of words.slice(0, 3)) {
        await a.keyboard.type(` ${word}`, { delay: 30 })
      }
    }
    await expect(a.locator('.ProseMirror:not([data-before])')).toHaveCount(1, { timeout: 20_000 })
    const early = await clickAndType(a, typing ? words.slice(3) : words, joining)
    await control({ set: { delay: 0 } })

    await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })
    await expect.poll(async () => counted(plain(await stored()), words), { timeout: 20_000 }).toEqual(words.map(() => 1))
    await expect.poll(async () => counted(await text(b), words), { timeout: 10_000 }).toEqual(words.map(() => 1))
    const shown = await text(a)
    await expect(fieldState(a)).not.toContainText('error')
    expect([early, counted(shown, words), inOrder(shown, words), inOrder(plain(await stored()), words), await field(a).evaluate(dom => dom.contains(document.activeElement)), errors]).toEqual([true, words.map(() => 1), [], [], true, []])
  })
}

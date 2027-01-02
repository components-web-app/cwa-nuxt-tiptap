import type { Page } from '@playwright/test'
import { START, conflict, control, count, editor, expect, expectEverywhere, field, fieldState, held, holdActions, ladder, networkOf, notice, outcome, plain, releaseActions, restore, stored, test, text, typeWords, version } from './fixtures'
import { deliverOnNextKey, expectEditable, heldMessages, lateCaret, publishNow, watch } from './scenarios'

const OLD = '<p>An old version</p>'

test('two people typing at once keep every word, once, in both windows and the stored text', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site)]
  const words = (await Promise.all([typeWords(a, 'a', 20, 'end'), typeWords(b, 'b', 20, 'start')])).flat()
  await expectEverywhere([a, b], words)
})

test('a second window opening while the first types repeats nothing', async ({ site, open }) => {
  const a = await open(site)
  const typing = typeWords(a, 'a', 30, 'end', 100)
  await expect(editor(a)).toContainText('a05')
  const b = await open(site)
  await expectEverywhere([a, b], await typing)
})

test('a window closed mid-word loses none of the words the other types', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site)]
  const typing = typeWords(a, 'a', 20, 'end')
  const theirs = typeWords(b, 'b', 30, 'start').catch(() => [])
  await expect(editor(b)).toContainText('b05')
  await b.context().close()
  await theirs
  await expectEverywhere([a], await typing)
  expect(count(await stored(), 'b00')).toBe(1)
})

test('plain typing offline for over 8 seconds shows no loader, and keeps everything once the window is back', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site)]
  const typing = typeWords(a, 'a', 20, 'end', 150)
  await expect(editor(b)).toContainText('a02')
  const seen = await watch(b)
  await b.context().setOffline(true)
  const went = Date.now()
  const typedOffline = await typeWords(b, 'b', 18, 'start', 500)
  const offline = Date.now() - went
  await expect(editor(b)).toContainText(typedOffline.at(-1)!)
  expect(count(await text(a), 'b00')).toBe(0)
  await b.context().setOffline(false)

  await expectEverywhere([a, b], [...await typing, ...typedOffline])
  expect([offline > 8_000, (await seen()).filter(state => state.waiting || !state.editable)]).toEqual([true, []])
})

test('the server restarting while both type loses nothing, once each window has tried again after its longest wait', async ({ site, open }) => {
  test.setTimeout(180_000)
  const [a, b] = [await open(site), await open(site)]
  const before = (await Promise.all([typeWords(a, 'a', 8, 'end'), typeWords(b, 'b', 8, 'start')])).flat()
  await site.stop('SIGTERM')
  const during = await typeWords(a, 'c', 5, 'end')
  await site.start()
  const after = await typeWords(b, 'd', 5, 'start')
  await expectEverywhere([a, b], [...before, ...during, ...after], 45_000)
})

test('keys typed as a window rejoins a restarted server, while its timers run late, stay in order where they were typed', async ({ site, open }) => {
  test.setTimeout(120_000)
  const a = await open(site, { cuttable: true })
  await a.clock.install()
  await a.reload()
  await a.locator('.ProseMirror p').last().click()
  await a.keyboard.press('End')
  await a.keyboard.type(' one.', { delay: 25 })
  await site.stop('SIGTERM')
  await a.keyboard.type(' two.', { delay: 25 })
  networkOf(a).holdHellos()
  await site.start()
  await expect.poll(networkOf(a).hellos, { timeout: 60_000 }).toBeGreaterThan(0)
  await a.evaluate(() => document.querySelector('.ProseMirror')!.setAttribute('data-before', ''))
  await a.clock.pauseAt(await a.evaluate(() => Date.now() + 5))
  networkOf(a).greet()
  await expect.poll(() => a.evaluate(() => !!document.activeElement?.closest('.ProseMirror:not([data-before])'))).toBe(true)
  await a.keyboard.type(' x')
  await a.clock.resume()
  await a.keyboard.type('three.', { delay: 25 })

  await expect.poll(async () => [await text(a), plain(await stored())].map(found => found.endsWith('Last one. two. xthree.')), { timeout: 20_000 }).toEqual([true, true])
})

test('keys typed as a window\'s connection comes back, once it has asked to join with every word saved and before its join syncs, go in once each, asking nothing', async ({ site, open }) => {
  const a = await open(site, { cuttable: true })
  let sockets = 0
  a.on('websocket', () => sockets++)
  const asked = a.waitForResponse(response => response.url().endsWith('/_cwa/collaboration/id'))
  networkOf(a).dropAfter('"type":"saved"', true)
  const before = await typeWords(a, 'a', 1, 'end')
  await asked
  await expect.poll(() => sockets, { timeout: 15_000 }).toBeGreaterThan(0)
  await a.waitForTimeout(300)
  await a.keyboard.type(' late', { delay: 25 })
  networkOf(a).on()

  await expectEverywhere([a], [...before, 'late'])
  await expect(conflict(a)).toHaveCount(0)
})

test('a server stopped with typing not yet saved saves it before it exits, and names no text as unsaved', async ({ site, open }) => {
  await site.restart({ NITRO_SHUTDOWN_TIMEOUT: '6000' })
  const a = await open(site)
  const typed = await typeWords(a, 'a', 2, 'end')
  await site.stop('SIGTERM')
  const kept = await stored()

  expect([typed.map(word => count(kept, word)), site.lines(/stopped before saving/)]).toEqual([[1, 1], []])
})

for (const [api, set] of [['is down', { down: true }], ['answers too slowly', { delay: 20_000 }]] as const) {
  test(`a server stopped with typing it cannot save as the API ${api} exits in time, naming the text`, async ({ site, open }) => {
    await site.restart({ NITRO_SHUTDOWN_TIMEOUT: '6000' })
    const a = await open(site)
    await control({ set })
    await typeWords(a, 'a', 2, 'end')
    const asked = Date.now()
    await site.stop('SIGTERM')
    const took = Date.now() - asked
    await control({ set: { down: false, delay: 0 } })

    const named = site.lines(/stopped before saving|lost as the text unloads/)
    expect([took < 12_000, named.length, named.every(line => line.includes(`127.0.0.1:${site.port}/_api/component/html_contents/1#html`))]).toEqual([true, 1, true])
  })
}

test('typing deselected at once while the API is down for 15 seconds shows its save failed on the field, and is stored as its typist once the API is back and the field is selected again', async ({ site, open }) => {
  const page = await open(site, { path: '/editor?states' })
  await expect(page.getByTestId('stored')).toContainText('Last')
  await control({ fail: { mode: 'down', ms: 15_000 } })
  await page.locator('.ProseMirror p').last().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' FAIL12345', { delay: 25 })
  await page.getByRole('button', { name: 'Deselect' }).click()

  await expect(fieldState(page)).toContainText('error', { timeout: 20_000 })
  await expect.poll(async () => (await control()).failing, { timeout: 20_000 }).toBe(false)
  await page.getByRole('button', { name: 'Select' }).click()

  await expect.poll(stored, { timeout: 20_000 }).toContain('FAIL12345')
  await expect(fieldState(page)).not.toContainText('error')
  expect((await control()).log.filter((line: string) => line.startsWith('PATCH html 200')).map((line: string) => line.split(' ')[3])).toEqual(['admin'])
})

test('a restore reaches both windows, the other sees who restored it and the restorer sees no notice, and typing after it is kept', async ({ site, open }) => {
  const [a, restorer] = [await open(site), await open(site, { user: 'other' })]
  const typed = await typeWords(a, 'a', 5, 'end')
  await expectEverywhere([a, restorer], typed)
  await restore(restorer, OLD)
  await expect(outcome(restorer)).toHaveText('restore done', { timeout: 20_000 })

  await expect.poll(async () => [await text(a), await text(restorer), await stored()], { timeout: 20_000 }).toEqual(['An old version', 'An old version', OLD])
  await expect(notice(a)).toHaveText('Restored by other')
  expect([await notice(restorer).count(), await conflict(a).count()]).toEqual([0, 0])
  const after = await typeWords(restorer, 'b', 3, 'end')
  await expectEverywhere([a, restorer], after)
  const now = await text(a)
  expect(typed.filter(word => count(now, word))).toEqual([])
})

test('a restore while two people type saves their words before it, and asks nobody anything', async ({ site, open }) => {
  const [a, b, restorer] = [await open(site), await open(site, { user: 'other' }), await open(site, { user: 'third' })]
  const typed = (await Promise.all([typeWords(a, 'a', 6, 'end', 100), typeWords(b, 'b', 6, 'start', 100)])).flat()
  await restore(restorer, OLD)
  await expect(outcome(restorer)).toHaveText('restore done', { timeout: 20_000 })

  const { writes } = await control()
  const restoredAt = writes.findIndex((write: { user: string }) => write.user === 'third')
  const before = plain(String(writes.slice(0, restoredAt).filter((write: { html?: string }) => write.html).at(-1)?.html))
  expect(typed.filter(word => count(before, word) !== 1)).toEqual([])
  await expect.poll(async () => [await text(a), await text(b), await text(restorer)], { timeout: 20_000 }).toEqual(['An old version', 'An old version', 'An old version'])
  for (const page of [a, b]) {
    await expect(notice(page)).toHaveText('Restored by third')
  }
  for (const page of [a, b, restorer]) {
    await expect(conflict(page)).toHaveCount(0)
    await expect(field(page)).not.toHaveAttribute('aria-readonly', 'true')
  }
})

test('a change made elsewhere is saved as somebody connected, never with no cookie, also once the window has closed', async ({ site, open }) => {
  const a = await open(site)
  await control({ outside: '<p>Changed elsewhere</p>' })
  await expect.poll(() => text(a), { timeout: 20_000 }).toBe('Changed elsewhere')
  await a.context().close()
  await expect.poll(() => site.lines(/ unloaded /).length, { timeout: 10_000 }).toBe(1)
  const b = await open(site)
  await expect.poll(() => text(b), { timeout: 20_000 }).toBe('Changed elsewhere')

  expect((await control()).log.filter((line: string) => / 40[13] undefined$/.test(line))).toEqual([])
})

test('a text with nothing new to save unloads at the server\'s next check once its last window closes, waiting for nobody', async ({ site, open }) => {
  const a = await open(site)
  const typed = await typeWords(a, 'a', 2, 'end')
  await expectEverywhere([a], typed)
  await a.context().close()

  await expect.poll(() => site.lines(/ (unloaded|waiting) /).map(line => line.split(' ')[2]), { timeout: 7_000 }).toEqual(['unloaded'])
})

test('a person who loses access elsewhere while another types on is sent away by the next access check, and nothing they type after reaches anyone', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  await expectEverywhere([a, b], await typeWords(b, 'b', 3, 'start'))
  const saved = (await control({ set: { users: { admin: true, other: false, visitor: false } } })).log.length
  const typing = typeWords(a, 'a', 40, 'end', 100)
  await expect(editor(a)).toContainText('a05')
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('Home')
  await b.keyboard.type('Z')
  await expect(field(b)).toHaveAttribute('contenteditable', 'false', { timeout: 25_000 })
  const late = await typeWords(b, 'late', 3, 'start')

  await expectEverywhere([a], await typing)
  const [seen, theirs, kept] = [await text(a), await text(b), await stored()]
  expect([late.map(word => count(seen, word) + count(theirs, word) + count(kept, word)), (await control()).log.slice(saved).filter((line: string) => line.includes(' 200 other'))]).toEqual([[0, 0, 0], []])
})

test('a person the server refuses sees their text go read-only at once, not after the socket gives up on it', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  await expectEverywhere([a, b], await typeWords(b, 'b', 1, 'start'))
  await control({ set: { users: { admin: true, other: false, visitor: false } } })
  const closed = () => site.lines(/ refused/).length
  const before = closed()
  await typeWords(b, 'c', 1, 'start')
  await expect.poll(closed, { timeout: 10_000 }).toBe(before + 1)

  await expect(field(b)).toHaveAttribute('contenteditable', 'false', { timeout: 2_000 })
  await expect(field(a)).toHaveAttribute('contenteditable', 'true')
})

test('typing kept in a draft is there again once the text has unloaded and is opened again', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const a = await open(site)
  const typed = await typeWords(a, 'a', 5, 'end')
  await expectEverywhere([a], typed)
  await a.context().close()
  await expect.poll(() => site.lines(/ unloaded /).length, { timeout: 10_000 }).toBe(1)

  const b = await open(site)

  await expectEverywhere([b], typed)
  expect((await control()).draft).toBeTruthy()
})

test('a publish from outside keeps every word saved before it, and both windows follow it and go on to type into the next draft, losing none and asked nothing', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  const before = (await Promise.all([typeWords(a, 'a', 5, 'end', 150), typeWords(b, 'b', 5, 'start', 150)])).flat()
  await expectEverywhere([a, b], before)
  await control({ publish: true })
  await expect.poll(async () => (await control()).live.html, { timeout: 15_000 }).toContain('a04')
  for (const page of [a, b]) {
    await expect(version(page)).toHaveText('Live', { timeout: 15_000 })
    await expect.poll(() => text(page), { timeout: 15_000 }).toContain('a04')
  }

  const after = (await Promise.all([typeWords(a, 'c', 8, 'end', 150), typeWords(b, 'd', 8, 'start', 150)])).flat()

  await expectEverywhere([a, b], [...before, ...after], 30_000)
  await expect(version(a)).toHaveText('Draft', { timeout: 15_000 })
  expect([(await control()).published, await conflict(a).count(), await conflict(b).count()]).toEqual([1, 0, 0])
})

test('a state the API refuses as invalid is reported once and tried again only with backoff, never in a loop', async ({ site, open }) => {
  const counted = 4000
  const a = await open(site)
  await expectEverywhere([a], await typeWords(a, 'a', 2, 'end'))
  await control({ set: { invalidState: true } })
  const lines = site.log.length
  const before = (await control()).log.length

  await typeWords(a, 'b', 10, 'end', 400)
  await expect.poll(async () => (await control()).log.slice(before).filter((line: string) => line.includes('state 422')).length, { timeout: 10_000 }).toBeGreaterThan(0)
  await a.waitForTimeout(counted)

  const refusals = (await control()).log.slice(before).filter((line: string) => line.includes('state 422'))
  const reported = site.log.slice(lines).filter(line => line.includes(' invalid ') && line.includes('status=422'))
  expect([refusals.length > 0 && refusals.length <= 12, reported.length]).toEqual([true, 1])
})

test('a long text crosses whole', async ({ site, open }) => {
  const long = Array.from({ length: 400 }, (_, index) => `<p>Paragraph ${index} ${'lorem ipsum dolor sit amet '.repeat(10)}</p>`).join('')
  await control({ reset: { live: { html: long } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  const words = await typeWords(a, 'a', 3, 'end')
  await expectEverywhere([a, b], [...words, 'Paragraph 0 ', 'Paragraph 399 '])
  expect(long.length).toBeGreaterThan(100_000)
})

test('the other person\'s caret shows in our look, above the first line and in a list, and goes when they leave the field', async ({ site, open }, testInfo) => {
  await control({ reset: { live: { html: '<p>First line of the text</p><ul><li><p>An item</p></li></ul>' } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('End')
  const caret = a.locator('.cwa-tiptap-caret')
  await expect(caret).toHaveCount(1)
  const label = a.locator('.cwa-tiptap-caret-label')
  await expect(label).toHaveCSS('border-radius', '0px')
  await expect(label).toHaveCSS('font-size', '11px')
  await testInfo.attach('caret-first-line', { body: await a.screenshot(), contentType: 'image/png' })
  await b.locator('.ProseMirror li p').click()
  await expect(caret).toHaveCount(1)
  await testInfo.attach('caret-in-list', { body: await a.screenshot(), contentType: 'image/png' })
  await b.evaluate(() => (document.activeElement as HTMLElement).blur())
  await expect(caret).toHaveCount(0)
})

test('one socket per tab, and none for a visitor, who loads no editor code or styles, even once idle and prefetch timers have run', async ({ site, open, browser }) => {
  const context = await browser.newContext()
  const visitor = await context.newPage()
  const scripts: string[] = []
  let sockets = 0
  visitor.on('response', response => response.url().includes('/_nuxt/') && scripts.push(response.url()))
  visitor.on('websocket', () => sockets++)
  await visitor.clock.install()
  const page = await visitor.goto(`${site.origin}/field`)
  await expect.poll(() => visitor.evaluate(() => '__vue_app__' in document.querySelector('#__nuxt')!)).toBe(true)
  await expect(visitor.getByText('Sent by the server')).toBeVisible()
  await visitor.clock.runFor(30_000)
  await visitor.waitForLoadState('networkidle')
  const bodies = await Promise.all(scripts.map(async script => (await fetch(script)).text()))
  const styles = [await page!.text(), ...bodies.filter((_, index) => scripts[index]!.endsWith('.css'))]
  expect([sockets, bodies.filter(body => /hocuspocus|yjs|_cwa\/collaboration/i.test(body)).length, styles.filter(style => /\.ProseMirror|cwa-tiptap-caret/.test(style)).length]).toEqual([0, 0, 0])
  await context.close()

  const admin = await open(site)
  let adminSockets = 0
  admin.on('websocket', () => adminSockets++)
  await admin.goto(`${site.origin}/editor?two`)
  await expect(editor(admin)).toHaveCount(2, { timeout: 20_000 })
  await expect(editor(admin).first()).not.toHaveAttribute('aria-readonly', 'true', { timeout: 20_000 })
  await expect(editor(admin).last()).not.toHaveAttribute('aria-readonly', 'true', { timeout: 20_000 })
  expect(adminSockets).toBe(1)
})

test('two sites served by one server never share a text, even with the same address for it, and each site\'s calls name it', async ({ site: _site, siteClient }) => {
  await control({ set: { apart: true } })
  const [a, alsoA, b, alsoB] = await Promise.all([siteClient('demo-a.test'), siteClient('demo-a.test'), siteClient('demo-b.test'), siteClient('demo-b.test')])
  await Promise.all([a.synced(), alsoA.synced(), b.synced(), alsoB.synced()])
  a.type(' Apart')
  await expect.poll(alsoA.text, { timeout: 5_000 }).toContain('Apart')
  alsoB.type(' Bpart')
  await expect.poll(b.text, { timeout: 5_000 }).toContain('Bpart')
  expect([b.text().includes('Apart'), a.text().includes('Bpart')]).toEqual([false, false])
  const sites = (await control()).sites as string[]
  expect([sites.includes('GET state demo-a.test'), sites.includes('GET state demo-b.test'), sites.filter(line => !/ demo-[ab]\.test$/.test(line))]).toEqual([true, true, []])
})

test('a connection may not open another site\'s text', async ({ site: _site, siteClient }) => {
  const intruder = await siteClient('demo-a.test', 'demo-b.test')
  await expect.poll(intruder.refused, { timeout: 10_000 }).toBe(true)
})

test('the site\'s calls for a text name its site when joining, saving and checking again later', async ({ site, open }) => {
  const page = await open(site)
  await expectEverywhere([page], await typeWords(page, 'a', 2, 'end'))
  await expect.poll(async () => ((await control()).sites as string[]).some(line => line.startsWith('PATCH html')), { timeout: 10_000 }).toBe(true)
  const before = (await control()).sites as string[]
  await expect.poll(async () => ((await control()).sites as string[]).slice(before.length).filter(line => line.startsWith('GET state')).length, { timeout: 25_000 }).toBeGreaterThan(0)

  expect(((await control()).sites as string[]).filter(line => !line.endsWith(` 127.0.0.1:${site.port}`))).toEqual([])
})

test('keys pressed while someone publishes are held, then go in once it is done, in order, at the typist\'s caret, and the other person\'s caret comes back', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  await expectEverywhere([a, b], await typeWords(a, 'f', 1, 'end'))
  await expect(version(a)).toHaveText('Draft', { timeout: 15_000 })
  await b.locator('.ProseMirror p').last().click()
  await b.keyboard.press('End')
  await expect(a.locator('.cwa-tiptap-caret')).toHaveCount(1)
  await holdActions(a)
  await publishNow(a)
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  await expect(field(b)).toHaveAttribute('aria-readonly', 'true')
  await b.keyboard.type(' h1 h2 h3', { delay: 40 })
  expect(await text(b)).toBe('FirstLast f00')
  await releaseActions(a)

  await expect(held(b)).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(() => text(b), { timeout: 10_000 }).toBe('FirstLast f00 h1 h2 h3')
  await expect(b.locator('.ProseMirror')).toBeFocused()
  await expect(a.locator('.cwa-tiptap-caret')).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(async () => plain((await control()).live.html), { timeout: 15_000 }).toBe('First Last f00')
  await expectEverywhere([a, b], ['f00', 'h1', 'h2', 'h3'])
})

test('keys a window holds through another\'s restore, its connection dropping as the lock reaches it, go in once it has rejoined and the restore is done, in order at its caret mid-text, once each in both windows and the store', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { cuttable: true })]
  await expectEverywhere([a, b], await typeWords(b, 'b', 1, 'end'))
  let sockets = 0
  b.on('websocket', () => sockets++)
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('Home')
  await b.keyboard.press('ArrowRight')
  await b.keyboard.press('ArrowRight')
  await b.keyboard.press('ArrowRight')
  networkOf(b).dropAfter('"type":"lock"')
  await holdActions(a)
  await restore(a, (await control()).live.html)
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  await b.keyboard.type(' k1 k2', { delay: 40 })
  await expect.poll(() => sockets, { timeout: 15_000 }).toBeGreaterThan(0)
  await expect(held(b)).toBeVisible()
  await releaseActions(a)

  await expect(held(b)).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(async () => [await text(a), await text(b), plain(await stored())], { timeout: 20_000 }).toEqual(['Fir k1 k2stLast b00', 'Fir k1 k2stLast b00', 'Fir k1 k2st Last b00'])
  await expectEverywhere([a, b], ['k1', 'k2', 'b00'])
})

const KEEPLESS = 'Some of your words can\'t go back in where you typed them. Copy them before you continue.'
const keepless = (page: Page) => page.getByRole('group', { name: KEEPLESS })

async function copied(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.locator('.cwa-tiptap-conflict').getByRole('button', { name: 'Copy' }).click()
  return page.evaluate(() => navigator.clipboard.readText())
}

test('a change from outside that cannot finish while the API fails runs again once the API is back, and shows the typing not saved yet that it removed, offering only Copy and Use theirs when its paragraph is gone', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  await expectEverywhere([a, b], await typeWords(b, 'b', 2, 'end'))
  await control({ fail: { mode: 500, ms: 6_000 } })
  await b.keyboard.type(' unsaved', { delay: 25 })
  await expect.poll(() => text(a), { timeout: 10_000 }).toContain('unsaved')
  await control({ outside: OLD, by: '/_api/users/third' })
  await expect.poll(async () => (await control()).failing, { timeout: 15_000 }).toBe(false)

  await expect(conflict(b)).toBeVisible({ timeout: 20_000 })
  await expect(conflict(b)).toHaveAccessibleName(/Changed outside the editor \(by third\)/)
  expect(await copied(b)).toContain('unsaved')
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect(keepless(b)).toBeVisible()
  expect(await copied(b)).toContain('unsaved')
  expect((await keepless(b).getByRole('button').allTextContents()).map(name => name.trim())).toEqual(['Use theirs', 'Copy'])
  await expect.poll(async () => [await text(a), plain(await stored())], { timeout: 20_000 }).toEqual(['An old version', 'An old version'])
  await expect(notice(a)).not.toHaveText(/kept their version/)
})

test('a change from outside that rewrites only another paragraph shows the typing not saved yet that it removed, and Keep mine puts it back where it was typed, once, for everyone', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  await control({ fail: { mode: 500, ms: 6_000 } })
  await b.locator('.ProseMirror p').nth(-1).click()
  await b.keyboard.press('End')
  await b.keyboard.type(' kept1 kept2', { delay: 25 })
  await expect.poll(() => text(a), { timeout: 10_000 }).toContain('kept2')
  await control({ outside: '<p>Changed first</p><p>Last</p>', by: '/_api/users/third' })
  await expect.poll(async () => (await control()).failing, { timeout: 15_000 }).toBe(false)

  await expect(conflict(b)).toBeVisible({ timeout: 20_000 })
  expect(await copied(b)).toContain('kept1 kept2')
  await b.getByRole('button', { name: 'Keep mine' }).click()
  await expect(conflict(b)).toHaveCount(0)
  await expect(keepless(b)).toHaveCount(0)
  await expectEverywhere([a, b], ['kept1', 'kept2'], 30_000)
  await expect.poll(async () => [await text(a), await text(b), plain(await stored())], { timeout: 20_000 }).toEqual(['Changed firstLast kept1 kept2', 'Changed firstLast kept1 kept2', 'Changed first Last kept1 kept2'])
  await expectEditable(b)
})

test('a Publish while two windows type keeps every word they type, published or in the next draft, publishes once and asks nobody anything', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const [a, b, publisher] = [await open(site), await open(site), await open(site)]
  const first = await typeWords(a, 'f', 2, 'end')
  await expectEverywhere([a, b], first)
  await expect(version(publisher)).toHaveText('Draft', { timeout: 15_000 })
  const seen = [await watch(a), await watch(b)]
  const typing = Promise.all([typeWords(a, 'a', 24, 'end', 150), typeWords(b, 'b', 24, 'start', 150)])
  await expect(editor(a)).toContainText('a05')
  await expect(editor(a)).toContainText('b05')
  await publishNow(publisher)
  const typed = (await typing).flat()

  await expectEverywhere([a, b], [...first, ...typed], 30_000)
  const states = [...await seen[0]!(), ...await seen[1]!()]
  expect([(await control()).published, states.filter(state => state.conflict)]).toEqual([1, []])
})

type Dom = HTMLElement & { editor: { commands: { setTextSelection: (range: { from: number, to: number }) => void }, state: { doc: { textBetween: (from: number, to: number) => string }, selection: { from: number, to: number } } } }

async function dropFirstWordAtEnd(page: Page) {
  await field(page).evaluate((dom) => {
    dom.focus()
    ;(dom as Dom).editor.commands.setTextSelection({ from: 1, to: 5 })
  })
  await expect.poll(() => field(page).evaluate((dom) => {
    const { state } = (dom as Dom).editor
    return [state.doc.textBetween(state.selection.from, state.selection.to), getSelection()?.toString()]
  })).toEqual(['Drag', 'Drag'])
  await page.evaluate(() => {
    const data = new DataTransfer()
    const source = getSelection()!.anchorNode!.parentElement!
    const from = getSelection()!.getRangeAt(0).getBoundingClientRect()
    const box = document.querySelector('.ProseMirror p:last-child')!.getBoundingClientRect()
    const to = { x: box.right - 2, y: box.top + box.height / 2 }
    const target = document.elementFromPoint(to.x, to.y)!
    const drag = (on: Element, type: string, at: { x: number, y: number }) => on.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.x, clientY: at.y }))
    drag(source, 'dragstart', { x: from.x + from.width / 2, y: from.y + from.height / 2 })
    drag(target, 'dragover', to)
    drag(target, 'drop', to)
    drag(source, 'dragend', to)
  })
}

test('a selection dropped elsewhere in a window whose text is locked moves nothing in either window or the store, and the same drag moves it once the lock ends', async ({ site, open }) => {
  const DRAG = '<p>Drag me here</p><p>Drop target</p>'
  await control({ reset: { live: { html: DRAG } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  await holdActions(b)
  await restore(b, DRAG)
  await expect(field(a)).toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
  await dropFirstWordAtEnd(a)
  expect(await text(a)).toBe('Drag me hereDrop target')
  await releaseActions(b)
  await expect(outcome(b)).toHaveText('restore done', { timeout: 15_000 })
  await expect(field(a)).not.toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
  expect([await text(a), await text(b), await stored()]).toEqual(['Drag me hereDrop target', 'Drag me hereDrop target', DRAG])
  await dropFirstWordAtEnd(a)

  await expect.poll(async () => [await text(a), await text(b), await stored()].map(found => [found.includes('Drag me'), found.includes('targetDrag')]), { timeout: 20_000 }).toEqual([[false, true], [false, true], [false, true]])
})

test('an API write while two people type tells each why the text changed, and every word they typed before it stays in the text or is shown in their own message', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  const seen = [await watch(a), await watch(b)]
  const typing = Promise.all([typeWords(a, 'a', 8, 'end', 150), typeWords(b, 'b', 8, 'start', 150)])
  await expect(editor(a)).toContainText('a04')
  await expect(editor(a)).toContainText('b04')
  await control({ outside: '<p>Written by the API</p>' })
  const typed = (await typing).map(words => words.slice(0, 5))
  await a.waitForTimeout(5_000)

  const kept = [await text(a), await text(b), await stored()]
  const messages = await Promise.all([a, b].map(async page => await page.locator('.cwa-tiptap-conflict').isVisible() ? copied(page) : ''))
  const unshown = typed.map((words, at) => words.filter(word => !kept.every(found => count(found, word) === 1) && count(messages[at]!, word) === 0))
  const told = (await Promise.all(seen.map(states => states()))).map(each => each.some(state => state.notices.includes('Changed outside the editor') || state.conflict))
  expect([unshown, told]).toEqual([[[], []], [true, true]])
})
test('an API write that changes nothing shows no lock and no notice in any window', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site)]
  await expectEverywhere([a, b], await typeWords(a, 'a', 3, 'end'))
  const seen = [await watch(a), await watch(b)]
  const { live } = await control()
  await control({ outside: live.html })
  await expectEverywhere([a, b], await typeWords(b, 'b', 3, 'end'))

  await expect.poll(async () => (await control()).rows[0].row?.forVersion, { timeout: 10_000 }).toBe((await control()).live.v)
  const states = [...await seen[0]!(), ...await seen[1]!()]
  expect(states.filter(state => !state.editable || state.notices || state.conflict)).toEqual([])
})
for (const choice of ['Keep mine', 'Use theirs'] as const) {
  test(`a window whose messages are held up for over 1.5 s during a restore is shown its words afterwards, read-only, and ${choice} ${choice === 'Keep mine' ? 'puts its version back for everyone' : 'keeps the restore'}`, async ({ site, open }) => {
    const [a, b] = [await open(site), await open(site, { user: 'other', cuttable: true })]
    await expectEverywhere([a, b], await typeWords(b, 'b', 2, 'end'))
    networkOf(b).off()
    await b.keyboard.type(' offline1 offline2', { delay: 25 })
    await restore(a, OLD)
    await expect(outcome(a)).toHaveText('restore done', { timeout: 20_000 })
    await expect.poll(() => text(a)).toBe('An old version')
    networkOf(b).on()

    await expect(conflict(b)).toBeVisible({ timeout: 40_000 })
    await expect(field(b)).toHaveAttribute('aria-readonly', 'true')
    await b.getByRole('button', { name: choice }).click()
    await expect(conflict(b)).toHaveCount(0)
    if (choice === 'Keep mine') {
      await expectEverywhere([a, b], ['b00', 'b01', 'offline1', 'offline2'], 30_000)
      await expect(notice(a)).toHaveText('other kept their version')
    }
    else {
      await expect.poll(async () => [await text(a), await text(b), await stored()], { timeout: 10_000 }).toEqual(['An old version', 'An old version', OLD])
    }
    await expectEditable(b)
    await expectEverywhere([a, b], await typeWords(b, 'c', 2, 'end'))
  })
}
test('a window whose lock goes unanswered shows a loader after 2 s and "Waiting for the server…" after 8 s, holding its keys until it is done', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site)]
  await expectEverywhere([a, b], await typeWords(b, 'b', 1, 'end'))
  const seen = await watch(b)
  await holdActions(a)
  await restore(a, (await control()).live.html)
  await expect(held(b)).toBeVisible({ timeout: 10_000 })
  const locked = Date.now()
  await b.keyboard.type(' k1 k2', { delay: 40 })
  await expect(b.getByRole('status').filter({ hasText: 'Waiting for the server…' })).toBeVisible({ timeout: 12_000 })
  const waited = Date.now() - locked
  expect(await text(b)).toBe('FirstLast b00')
  await releaseActions(a)

  await expect.poll(() => text(b), { timeout: 15_000 }).toBe('FirstLast b00 k1 k2')
  await expect(ladder(b)).toHaveCount(0)
  const states = (await seen()).filter(state => state.t >= locked)
  const loader = states.find(state => state.waiting)!.t - locked
  expect([loader >= 1_500 && loader < 3_000, waited >= 7_500]).toEqual([true, true])
})
test('a 500 at the cut leaves everyone editable, publishes nothing, and saves the typing once the API is back', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const [a, b] = [await open(site, { path: '/editor?states' }), await open(site)]
  await expectEverywhere([a, b], await typeWords(a, 'a', 2, 'end'))
  await expect(version(a)).toHaveText('Draft', { timeout: 15_000 })
  await control({ set: { refuse: 1000 } })
  const typed = await typeWords(b, 'u', 2, 'end')
  await expect.poll(() => text(a), { timeout: 10_000 }).toContain('u01')
  await publishNow(a)

  await expect(outcome(a)).toHaveText(/^publish failed/, { timeout: 20_000 })
  await control({ set: { refuse: 0 } })
  await expectEditable(a)
  await expectEditable(b)
  const after = await typeWords(b, 'v', 2, 'end')
  await expectEverywhere([a, b], ['a00', 'a01', ...typed, ...after], 30_000)
  expect([(await control()).published, (await control()).live.html, await conflict(a).count(), await conflict(b).count()]).toEqual([0, START, 0, 0])
})

test('a click and End made just before another person\'s typing arrives still place the caret, before the browser has reported them', async ({ site, open }) => {
  await control({ reset: { live: { html: '<p>First</p><p>Second line</p>' } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  await a.locator('.ProseMirror p').first().click()
  await a.keyboard.press('End')
  await lateCaret(a)
  await a.locator('.ProseMirror p').last().click({ position: { x: 2, y: 4 } })
  await a.keyboard.press('End')
  const before = await heldMessages(a)
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('End')
  await b.keyboard.type('Z')
  await expect.poll(() => heldMessages(a)).toBeGreaterThan(before)
  await b.waitForTimeout(500)
  await deliverOnNextKey(a)
  await a.keyboard.type('X')

  await expect.poll(() => text(a)).toBe('FirstZSecond lineX')
  await expect.poll(() => text(b)).toBe('FirstZSecond lineX')
})

import type { Page } from '@playwright/test'
import { START, control, count, editor, expect, expectEverywhere, field, fieldState, held, keepingMine, stored, test, text, typeWords } from './fixtures'

const waitingNotice = (page: Page) => page.getByRole('status').filter({ hasText: 'Waiting for someone to choose which text to keep…' })
const KEPT = 'What you type goes in once it is done.'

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

test('a window offline for five seconds while both type keeps everything when it is back', async ({ site, open }) => {
  const offline = 5000
  const [a, b] = [await open(site), await open(site)]
  const typing = typeWords(a, 'a', 20, 'end', 150)
  await expect(editor(b)).toContainText('a02')
  await b.context().setOffline(true)
  const typedOffline = typeWords(b, 'b', 10, 'start')
  await b.waitForTimeout(offline)
  expect(count(await text(a), 'b00')).toBe(0)
  await b.context().setOffline(false)
  await expectEverywhere([a, b], [...await typing, ...await typedOffline])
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

  await expect(fieldState(page)).toContainText('error', { timeout: 15_000 })
  await expect.poll(async () => (await control()).failing, { timeout: 20_000 }).toBe(false)
  await page.getByRole('button', { name: 'Select' }).click()

  await expect.poll(stored, { timeout: 20_000 }).toContain('FAIL12345')
  await expect(fieldState(page)).not.toContainText('error')
  expect((await control()).log.filter((line: string) => line.startsWith('PATCH html 200')).map((line: string) => line.split(' ')[3])).toEqual(['admin'])
})

test('a restored version reaches both windows, and typing after it is kept', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site)]
  const typed = await typeWords(a, 'a', 5, 'end')
  await expectEverywhere([a, b], typed)
  await control({ outside: '<p>An old version</p>' })
  await expect.poll(async () => [await text(a), await text(b), await stored()], { timeout: 20_000 }).toEqual(['An old version', 'An old version', '<p>An old version</p>'])
  const after = await typeWords(b, 'b', 3, 'end')
  await expectEverywhere([a, b], after)
  const now = await text(a)
  expect(typed.filter(word => count(now, word))).toEqual([])
})

test('a restore while two people type asks only them, never the admin who restored: one keeps theirs, which every window then shows, the other loads the restore', async ({ site, open }) => {
  const [a, b, restorer] = [await open(site), await open(site, { user: 'other' }), await open(site, { user: 'third' })]
  const typed = [...await typeWords(a, 'a', 3, 'end'), ...await typeWords(b, 'b', 3, 'start'), ...await typeWords(restorer, 'c', 2, 'end')]
  await expectEverywhere([a, b, restorer], typed)
  await control({ set: { refuse: 1000 } })
  const unsaved = [...await typeWords(a, 'x', 2, 'end'), ...await typeWords(b, 'y', 2, 'start'), ...await typeWords(restorer, 'z', 2, 'end')]
  await control({ outside: '<p>An old version</p>', by: '/_api/users/third' })
  await expect.poll(async () => [await text(a), await text(b), await text(restorer)], { timeout: 3_000 }).toEqual(['An old version', 'An old version', 'An old version'])
  await expect(a.getByTestId('remote-change-keep')).toBeVisible()
  await expect(b.getByTestId('remote-change-accept')).toBeVisible()
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.type('blocked', { delay: 25 })
  await expect(restorer.getByTestId('remote-change')).toHaveCount(0)
  expect([await text(b), await text(a)]).toEqual(['An old version', 'An old version'])
  await b.getByTestId('remote-change-accept').click()
  await expect(b.getByTestId('remote-change')).toHaveCount(0)
  for (const waiting of [b, restorer]) {
    await expect(field(waiting)).toHaveAttribute('aria-readonly', 'true')
    await expect(waitingNotice(waiting)).toBeVisible()
  }
  await restorer.locator('.ProseMirror p').first().click()
  await restorer.keyboard.type('blocked', { delay: 25 })
  expect([await text(restorer), await text(a), await text(b)]).toEqual(['An old version', 'An old version', 'An old version'])
  await control({ set: { refuse: 0 } })
  await a.getByTestId('remote-change-keep').click()
  await expectEverywhere([a, b, restorer], [...typed, ...unsaved], 40_000)
  for (const page of [a, b, restorer]) {
    await expect(page.getByTestId('remote-change')).toHaveCount(0)
    await expect(editor(page)).not.toHaveAttribute('aria-readonly', 'true')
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

test('a text with nothing new to save unloads as soon as its last window closes, waiting for nobody', async ({ site, open }) => {
  const a = await open(site)
  const typed = await typeWords(a, 'a', 2, 'end')
  await expectEverywhere([a], typed)
  await a.context().close()

  await expect.poll(() => site.lines(/ (unloaded|waiting) /).map(line => line.split(' ')[2]), { timeout: 3_000 }).toEqual(['unloaded'])
})

test('a person who loses access elsewhere while another types on is sent away by the next save, and nothing they type after reaches anyone', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  await expectEverywhere([a, b], await typeWords(b, 'b', 3, 'start'))
  const saved = (await control({ set: { users: { admin: true, other: false, visitor: false } } })).log.length
  const typing = typeWords(a, 'a', 40, 'end', 100)
  await expect(editor(a)).toContainText('a05')
  await b.locator('.ProseMirror p').first().click()
  await b.keyboard.press('Home')
  await b.keyboard.type('Z')
  await expect(field(b)).toHaveAttribute('contenteditable', 'false', { timeout: 15_000 })
  const late = await typeWords(b, 'late', 3, 'start')

  await expectEverywhere([a], await typing)
  const [seen, theirs, kept] = [await text(a), await text(b), await stored()]
  expect([late.map(word => count(seen, word) + count(theirs, word) + count(kept, word)), (await control()).log.slice(saved).filter((line: string) => line.includes(' 200 other'))]).toEqual([[0, 0, 0], []])
})

test('a person the server refuses sees their text go read-only at once, not after the socket gives up on it', async ({ site, open }) => {
  const [a, b] = [await open(site), await open(site, { user: 'other' })]
  await expectEverywhere([a, b], await typeWords(b, 'b', 1, 'start'))
  await control({ set: { users: { admin: true, other: false, visitor: false } } })
  const closed = () => site.lines(/ closed /).length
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

test('a publish from outside keeps every word saved before it, and both windows go on to type into the next draft, losing none', async ({ site, open }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  const before = (await Promise.all([typeWords(a, 'a', 5, 'end', 150), typeWords(b, 'b', 5, 'start', 150)])).flat()
  await expectEverywhere([a, b], before)
  await control({ publish: true })
  await expect.poll(async () => (await control()).live.html, { timeout: 15_000 }).toContain('a04')

  const after = (await Promise.all([typeWords(a, 'c', 8, 'end', 150), typeWords(b, 'd', 8, 'start', 150)])).flat()

  await expectEverywhere([a, b], [...before, ...after], 30_000)
  expect((await control()).published).toBe(1)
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
  const reported = site.log.slice(lines).filter(line => line.includes(' failed ') && line.includes('reason=htmlHash'))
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
  expect(adminSockets).toBe(1)
})

test('two sites served by one server never share a text, even with the same address for it, and each site\'s calls name it', async ({ site: _site, siteClient }) => {
  const [a, alsoA, b] = [siteClient('demo-a.test'), siteClient('demo-a.test'), siteClient('demo-b.test')]
  await Promise.all([a.synced(), alsoA.synced(), b.synced()])
  a.type(' Apart')
  await expect.poll(alsoA.text, { timeout: 5_000 }).toContain('Apart')
  await b.flush('after-apart')
  expect(b.text()).not.toContain('Apart')
  const sites = (await control()).sites as string[]
  expect([sites.includes('GET state demo-a.test'), sites.includes('GET state demo-b.test'), sites.filter(line => !/ demo-[ab]\.test$/.test(line))]).toEqual([true, true, []])
})

test('a connection may not open another site\'s text', async ({ site: _site, siteClient }) => {
  const intruder = siteClient('demo-a.test', 'demo-b.test')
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

test('a text held by one window\'s Publish is read-only in every other window, showing why, keeps every word typed before and during the hold, in order, at the typist\'s caret, and is editable again once released', async ({ site, open, siteClient }) => {
  const pages = [await open(site), await open(site)]
  const publishing = siteClient(`127.0.0.1:${site.port}`)
  await publishing.synced()
  const typing = typeWords(pages[1]!, 'b', 16, 'end')
  await expect(editor(pages[1]!)).toContainText('b01')
  publishing.hold('publishing')
  for (const page of pages) {
    await expect(field(page)).toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
    await expect(held(page)).toHaveText(`Publishing… ${KEPT}`)
  }
  const typed = await typing
  await expect(pages[1]!.locator('.ProseMirror')).toBeFocused()
  publishing.hold(false)

  for (const page of pages) {
    await expect(field(page)).not.toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
    await expect(held(page)).toHaveCount(0)
  }
  await expectEverywhere(pages, typed)
  const shown = await text(pages[1]!)
  expect(shown).toBe(`FirstLast ${typed.join(' ')}`)
  await pages[1]!.keyboard.type(' after', { delay: 25 })
  await expect.poll(() => text(pages[0]!), { timeout: 10_000 }).toBe(`${shown} after`)
  await expect.poll(async () => (await stored()).replace(/<[^>]+>/g, ''), { timeout: 20_000 }).toBe(`${shown} after`)
})

test('a change from outside while a save is refused asks the typist, makes every other window wait, and once kept every window shows the typing', async ({ site, open }) => {
  const pages = [await open(site), await open(site)]
  await expectEverywhere(pages, await typeWords(pages[1]!, 'b', 2, 'end'))
  await control({ set: { refuse: 1000 } })
  await pages[1]!.keyboard.type(' unsaved', { delay: 25 })
  await expect.poll(() => text(pages[0]!), { timeout: 10_000 }).toContain('unsaved')
  await control({ outside: '<p>An old version</p>', by: '/_api/users/third' })
  await expect(pages[1]!.getByTestId('remote-change-keep')).toBeVisible({ timeout: 10_000 })
  await expect(waitingNotice(pages[0]!)).toBeVisible()
  await control({ set: { refuse: 0 } })
  await pages[1]!.getByTestId('remote-change-keep').click()

  await expectEverywhere(pages, ['b00', 'b01', 'unsaved'], 30_000)
  for (const page of pages) {
    await expect(waitingNotice(page)).toHaveCount(0)
    await expect(editor(page)).not.toHaveAttribute('aria-readonly', 'true')
  }
})

test('a Publish held and flushed on the draft\'s text while two windows type keeps every word they type, published or in the next draft once those asked keep theirs', async ({ site, open, siteClient }) => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  const first = await typeWords(a, 'f', 2, 'end')
  await expectEverywhere([a, b], first)
  const publishing = siteClient(`127.0.0.1:${site.port}`, undefined, undefined, (await control()).draft.iri)
  await publishing.synced()
  const keeping = keepingMine([a, b])
  const typing = Promise.all([typeWords(a, 'a', 24, 'end', 150), typeWords(b, 'b', 24, 'start', 150)])
  await expect(editor(a)).toContainText('a05')
  await expect(editor(a)).toContainText('b05')
  publishing.hold('publishing')
  await publishing.flush('f')
  await control({ publish: true })
  publishing.hold(false)
  const typed = (await typing).flat()

  await expectEverywhere([a, b], [...first, ...typed], 30_000)
  await keeping()
  expect((await control()).published).toBe(1)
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

test('a selection dropped elsewhere in a window whose text is held moves nothing in either window or the store, and the same drag moves it once the hold ends', async ({ site, open, siteClient }) => {
  await control({ reset: { live: { html: '<p>Drag me here</p><p>Drop target</p>' } }, set: { reword: 'none' } })
  const [a, b] = [await open(site), await open(site)]
  const publishing = siteClient(`127.0.0.1:${site.port}`)
  await publishing.synced()
  publishing.hold('publishing')
  await expect(field(a)).toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
  await dropFirstWordAtEnd(a)
  await publishing.flush('after-drop')
  expect([await text(a), await text(b), await stored()]).toEqual(['Drag me hereDrop target', 'Drag me hereDrop target', '<p>Drag me here</p><p>Drop target</p>'])
  publishing.hold(false)
  await expect(field(a)).not.toHaveAttribute('aria-readonly', 'true', { timeout: 10_000 })
  await dropFirstWordAtEnd(a)

  await expect.poll(async () => [await text(a), await text(b), await stored()].map(found => [found.includes('Drag me'), found.includes('targetDrag')]), { timeout: 20_000 }).toEqual([[false, true], [false, true], [false, true]])
})

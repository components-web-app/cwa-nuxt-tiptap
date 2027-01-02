import { LOCKED, START, conflict, control, copied, copyOnly, editor, expect, expectEverywhere, listenRedis, networkOf, outcome, plain, restore, stored, test, text, typeWords, version } from './fixtures'
import { problems, publishNow, typeAtEnd, watch } from './scenarios'

const STATES = '/editor?states'

test.beforeEach(async () => {
  await control({ reset: { drafts: true, live: { html: START } }, set: { reword: 'none' } })
})

test('two people on two servers linked through Redis typing at once keep every word, once, in both windows and the stored text', async ({ linked, open }) => {
  const [a, b] = [await open(linked[0]), await open(linked[1])]
  const words = (await Promise.all([typeWords(a, 'a', 15, 'end'), typeWords(b, 'b', 15, 'start')])).flat()
  await expectEverywhere([a, b], words, 30_000)
})

test('template: a Publish on one server while someone on the other types crosses Redis, keeps their focus, wipes none of their letters, keeps all their words in both windows asking nobody anything, puts their later typing in a new draft, and shows a visitor only what was published', async ({ linked, open, linkedBrowsers }) => {
  test.setTimeout(150_000)
  const [a, b] = [await open(linked[0], { path: STATES }), await open(linked[1], { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  await typeAtEnd(a, ' pubA')
  await expect(editor(b)).toContainText('pubA', { timeout: 15_000 })
  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
  await b.locator('.ProseMirror p').last().click()
  await b.keyboard.press('ControlOrMeta+End')
  const [seenA, seenB] = [await watch(a), await watch(b)]
  const words = ' bravo one two three four five six seven'
  const typing = b.keyboard.type(words, { delay: 90 })
  await expect(editor(b)).toContainText('bravo')
  await publishNow(a)
  await typing
  await expect(outcome(a)).toHaveText('publish done', { timeout: 20_000 })

  await expect(b.locator('.ProseMirror')).toBeFocused()
  await expect.poll(async () => [await text(a), await text(b)].map(found => found.slice(found.indexOf('pubA'))), { timeout: 30_000 }).toEqual([`pubA${words}`, `pubA${words}`])
  const final = (await text(b)).slice((await text(b)).indexOf('pubA') + 4)
  const statesB = await seenB()
  const tails = statesB.map(state => state.text.includes('pubA') ? state.text.slice(state.text.indexOf('pubA') + 4) : '')
  expect([tails.filter(tail => !final.startsWith(tail)), [...await seenA(), ...statesB].filter(state => state.error || state.conflict).length, statesB.some(state => state.notices.includes(LOCKED))]).toEqual([[], 0, true])
  await typeAtEnd(b, ' afterpub')
  await expect(version(b)).toHaveText('Draft', { timeout: 20_000 })
  await expect(editor(a)).toContainText('afterpub', { timeout: 15_000 })
  await expect(editor(b)).toContainText('afterpub')

  const visitor = await (await linkedBrowsers[0].newContext()).newPage()
  await visitor.goto(`${linked[0].origin}/live`)
  await expect(visitor.locator('article')).toContainText('pubA')
  await expect(visitor.locator('article')).not.toContainText('afterpub')
  await visitor.context().close()
  expect(errors).toEqual([])
})

test('template: a restore from History on one server, while everything a window on the other sends is lost until it is cut, restores the draft for both, keeps that window\'s word on screen, and once its sends arrive again tells it "Restored by admin", with its unsaved word in its message and Copy, and Use theirs keeps the restore', async ({ linked, open }) => {
  test.setTimeout(120_000)
  const [a, b] = [await open(linked[0]), await open(linked[1], { user: 'other', cuttable: true })]
  await typeAtEnd(a, ' two words')
  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
  await expect(editor(b)).toContainText('two words', { timeout: 15_000 })
  await expect.poll(() => stored(), { timeout: 15_000 }).toContain('two words')
  networkOf(b).mute()
  await typeAtEnd(b, ' unsent')
  const restored = '<p>An earlier version</p>'
  await restore(a, restored)

  await expect(outcome(a)).toHaveText('restore done', { timeout: 20_000 })
  await expect.poll(() => text(a), { timeout: 20_000 }).toBe('An earlier version')
  await expect(editor(b)).toContainText('unsent')
  networkOf(b).on()
  await expect(copyOnly(b)).toBeVisible({ timeout: 20_000 })
  await expect(conflict(b)).toContainText('Restored by admin')
  expect(await copied(b)).toContain('unsent')
  await expect.poll(() => stored(), { timeout: 10_000 }).toBe(restored)
  await b.getByRole('button', { name: 'Use theirs' }).click()
  await expect(conflict(b)).toHaveCount(0)
  await expect.poll(async () => [await text(a), await text(b), await stored()], { timeout: 10_000 }).toEqual(['An earlier version', 'An earlier version', restored])
})

test('a server killed while both type loses no word that reached the other server, and saving goes on there within 15 s', async ({ linked, open }) => {
  test.setTimeout(150_000)
  await control({ reset: { live: { html: START } }, set: { reword: 'none' } })
  const a = await open(linked[0])
  await expect.poll(() => linked[0].lines(/ lease /).length, { timeout: 15_000 }).toBeGreaterThan(0)
  const b = await open(linked[1], { user: 'other' })
  const before = (await Promise.all([typeWords(a, 'a', 6, 'end', 100), typeWords(b, 'b', 6, 'start', 100)])).flat()
  await expectEverywhere([a, b], before, 30_000)
  const killed = Date.now()
  await linked[0].stop('SIGKILL')
  const during = await typeWords(b, 'c', 3, 'start', 100)
  await expect.poll(async () => {
    const kept = plain(String((await control()).live.html))
    return during.filter(word => !kept.includes(word))
  }, { timeout: 25_000 }).toEqual([])
  const resumed = Date.now() - killed
  await linked[0].start()
  const after = await typeWords(a, 'd', 3, 'end', 100)

  await expectEverywhere([a, b], [...before, ...during, ...after], 45_000)
  expect(resumed).toBeLessThan(15_000)
})

test('someone typing only on the other server is saved as themselves through it, and what the API answers stays on that server', async ({ linked, open, redis }) => {
  await control({ reset: { live: { html: START } }, set: { reword: 'none', setCookie: 'NEVERSHARED' } })
  const heard = await listenRedis(redis)
  const a = await open(linked[0])
  await expect.poll(() => linked[0].lines(/ lease /).length, { timeout: 15_000 }).toBeGreaterThan(0)
  const b = await open(linked[1], { user: 'other' })
  const typed = await typeWords(b, 'b', 4, 'end')
  await expectEverywhere([a, b], typed, 30_000)
  const messages = await heard.stop()

  const writes = (await control()).writes.filter((write: { html?: string }) => write.html?.includes('b03'))
  expect([writes.length > 0, writes.every((write: { user: string }) => write.user === 'other')]).toEqual([true, true])
  expect([messages.some(message => message.includes('"type":"write"')), messages.filter(message => /NEVERSHARED|user=/.test(message))]).toEqual([true, []])
})

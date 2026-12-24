import { START, control, editor, expect, expectEverywhere, keepingMine, test, text, typeWords, version } from './fixtures'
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

test('template: a Publish on one server while someone on the other types keeps their focus, wipes none of their letters, keeps all their words in both windows once those asked keep theirs, puts their later typing in a new draft, and shows a visitor only what was published', async ({ linked, open, linkedBrowsers }) => {
  test.setTimeout(150_000)
  const [a, b] = [await open(linked[0], { path: STATES }), await open(linked[1], { path: STATES })]
  const errors = [...problems(a), ...problems(b)]
  await typeAtEnd(a, ' pubA')
  await expect(editor(b)).toContainText('pubA', { timeout: 15_000 })
  await expect(version(a)).toHaveText('Draft', { timeout: 20_000 })
  await b.locator('.ProseMirror p').last().click()
  await b.keyboard.press('ControlOrMeta+End')
  const [seenA, seenB] = [await watch(a), await watch(b)]
  const keeping = keepingMine([a, b])
  const words = ' bravo one two three four five six seven'
  const typing = b.keyboard.type(words, { delay: 90 })
  await expect(editor(b)).toContainText('bravo')
  await publishNow(a)
  await typing

  await expect(b.locator('.ProseMirror')).toBeFocused()
  await expect.poll(async () => [await text(a), await text(b)].map(found => found.slice(found.indexOf('pubA'))), { timeout: 30_000 }).toEqual([`pubA${words}`, `pubA${words}`])
  await keeping()
  const final = (await text(b)).slice((await text(b)).indexOf('pubA') + 4)
  const statesB = await seenB()
  const tails = statesB.map(state => state.text.includes('pubA') ? state.text.slice(state.text.indexOf('pubA') + 4) : '')
  expect([tails.filter(tail => !final.startsWith(tail)), [...await seenA(), ...statesB].filter(state => state.error).length]).toEqual([[], 0])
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

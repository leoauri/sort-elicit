import { expect, test } from '@playwright/test'
import { open } from './session.js'

const AT = [[250, 250], [300, 250], [450, 250], [500, 250], [650, 250], [700, 250]]
const PENS = { a: [200, 200, 350, 300], b: [400, 200, 550, 300], c: [600, 200, 750, 300] }

// Open a session with three groups, all heard, and go on to describing them.
async function describe(page, info) {
  const s = await open(page, info, AT, PENS, (ids) => ({ played: ids }))
  await page.getByRole('button', { name: /Continue to describing/ }).click()
  await expect(page.locator('textarea')).toHaveCount(2)
  return s
}

const button = (page, name) => page.getByRole('button', { name })
const texts = (page) => page.locator('textarea').evaluateAll((es) => es.map((e) => e.value))
async function write(page, first, second) {
  await page.locator('textarea').nth(0).fill(first)
  await page.locator('textarea').nth(1).fill(second)
}

test('unsaved text survives skipping, going back to grouping and reloading', async ({ page }, info) => {
  const s = await describe(page, info)
  await write(page, 'bright', 'dull')
  await button(page, 'Skip for now').click()
  expect(await texts(page)).toEqual(['', '']) // another pair
  await button(page, 'Skip for now').click()
  await button(page, 'Skip for now').click()
  await expect.poll(() => texts(page)).toEqual(['bright', 'dull'])

  await button(page, /Back to grouping/).click()
  await button(page, /Continue to describing/).click()
  await expect.poll(() => texts(page)).toEqual(['bright', 'dull'])

  await expect.poll(async () => Object.keys((await s.saved()).drafts ?? {}).length).toBe(1)
  await expect.poll(async () => (await s.saved()).stage).toBe('elicit')
  await page.reload()
  await expect.poll(() => texts(page)).toEqual(['bright', 'dull'])
  expect(s.errors).toEqual([])
})

test('saving a description uses up its draft', async ({ page }, info) => {
  const s = await describe(page, info)
  await write(page, 'bright', 'dull')
  await button(page, /Save & next/).click()
  await expect.poll(() => texts(page)).toEqual(['', ''])
  await expect.poll(async () => Object.keys((await s.saved()).answers).length).toBe(1)
  const state = await s.saved()
  expect(Object.values(state.answers)[0].sides.map((x) => x.text)).toEqual(['bright', 'dull'])
  expect(state.drafts).toEqual({})
})

// Make every sound go on until it is stopped, and count those playing.
const endless = (page) => page.addInitScript(() => {
  window.live = new Set()
  const { start, stop } = AudioBufferSourceNode.prototype
  AudioBufferSourceNode.prototype.start = function (...a) { this.loop = true; window.live.add(this); return start.apply(this, a) }
  AudioBufferSourceNode.prototype.stop = function (...a) { window.live.delete(this); return stop.apply(this, a) }
})
const live = (page) => page.evaluate(() => window.live.size)

const WAYS_ON = {
  'skipping a pair': (page) => button(page, 'Skip for now').click(),
  'saving a pair': async (page) => {
    await write(page, 'bright', 'dull')
    expect(await live(page)).toBe(1) // typing doesn't stop it
    await button(page, /Save & next/).click()
  },
  'going back to grouping': (page) => button(page, /Back to grouping/).click(),
}
for (const [name, go] of Object.entries(WAYS_ON)) test(`${name} stops the sound`, async ({ page }, info) => {
  await endless(page)
  await describe(page, info)
  await button(page, /Play all/).first().click()
  await expect.poll(() => live(page)).toBe(1)
  await go(page)
  await expect.poll(() => live(page)).toBe(0)
})

test('going on to describing stops the sound', async ({ page }, info) => {
  await endless(page)
  const s = await open(page, info, AT, PENS, (ids) => ({ played: ids }))
  await s.click(...AT[0])
  await expect.poll(() => live(page)).toBe(1)
  await button(page, /Continue to describing/).click()
  await expect(page.locator('textarea')).toHaveCount(2)
  await expect.poll(() => live(page)).toBe(0)
})

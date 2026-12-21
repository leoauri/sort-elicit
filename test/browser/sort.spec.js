import { expect, test } from '@playwright/test'
import { computeTree } from '../../src/model.js'
import { seeded } from '../random.js'
import { open, rest } from './session.js'

const groupsOf = (s) => computeTree(s.dots, s.pens).dotPen

test('a sound swept to the far side of a pen goes round it and stops', async ({ page }, info) => {
  const s = await open(page, info, [[500, 290]], { a: [600, 200, 800, 400] })
  // One fast move: the pen carries the sound along on its left, while the
  // nearest free point to the sound's own spot is on its right.
  await s.drag([600, 200], [330, 200], { steps: 1, hold: () => rest(page) })
  await rest(page)
  // A sound that never rests also keeps the session from being saved.
  await expect.poll(async () => (await s.saved()).pens.a.x0).toBeCloseTo(330)
  const dot = (await s.saved()).dots[s.ids[0]]
  expect(dot.x).toBeCloseTo(544)
  expect(dot.y).toBeCloseTo(290)
  expect(s.errors).toEqual([])
})

for (const seed of [1, 2, 3]) test(`sounds come to rest and keep their group through random resizes (${seed})`, async ({ page }, info) => {
  const rnd = seeded(seed)
  const at = [[400, 330], ...Array.from({ length: 5 }, () => [560 + rnd() * 300, 120 + rnd() * 450])]
  const s = await open(page, info, at, { a: [300, 250, 520, 400] })
  let corner = [520, 400]
  for (let i = 0; i < 4; i++) {
    await s.drag(corner, [480 + rnd() * 400, 380 + rnd() * 250], { hold: () => rest(page) })
    await rest(page)
    corner = await page.locator('.pen-body').evaluate((e) => {
      const n = (a) => Number(e.getAttribute(a))
      return [n('x') + n('width'), n('y') + n('height')]
    })
  }
  await expect.poll(async () => (await s.saved()).pens.a.x1).toBeCloseTo(corner[0])
  expect(groupsOf(await s.saved())).toEqual(groupsOf(s.before))
  expect(s.errors).toEqual([])
})

test('a new pen pushes sounds out, and is still there after a reload', async ({ page }, info) => {
  const s = await open(page, info, [[400, 300], [450, 330]], {})
  await s.drag([300, 200], [600, 450])
  await rest(page)
  await expect.poll(async () => Object.keys((await s.saved()).pens).length).toBe(1)
  const state = await s.saved()
  const [pen] = Object.values(state.pens)
  expect([pen.x0, pen.y0, pen.x1, pen.y1].map(Math.round)).toEqual([300, 200, 600, 450])
  expect(groupsOf(state)).toEqual(groupsOf(s.before))
  await page.reload()
  await expect(page.locator('.pen-body')).toHaveCount(1)
})

test('drawing round pens nests them', async ({ page }, info) => {
  const s = await open(page, info, [[350, 300], [650, 300]], { a: [300, 250, 400, 350], b: [600, 250, 700, 350] })
  await s.drag([240, 190], [760, 420])
  await rest(page)
  await expect.poll(async () => Object.keys((await s.saved()).pens).length).toBe(3)
  const state = await s.saved()
  const outer = Object.keys(state.pens).find((id) => id !== 'a' && id !== 'b')
  expect(computeTree(state.dots, state.pens).parent).toEqual({ a: outer, b: outer, [outer]: null })
  expect(groupsOf(state)).toEqual(groupsOf(s.before))
})

test('a pen dragged into another nests in it, with its sounds', async ({ page }, info) => {
  const s = await open(page, info, [[250, 300], [650, 300]], { a: [200, 250, 300, 350], b: [500, 200, 800, 500] })
  await s.drag([200, 250], [600, 380])
  await rest(page)
  await expect.poll(async () => computeTree({}, (await s.saved()).pens).parent.a).toBe('b')
  const state = await s.saved()
  expect(groupsOf(state)).toEqual(groupsOf(s.before))
  expect(state.dots[s.ids[0]].x).toBeCloseTo(650)
  expect(state.dots[s.ids[0]].y).toBeCloseTo(430)
})

test('dragging a sound into a pen changes its group', async ({ page }, info) => {
  const s = await open(page, info, [[250, 300]], { a: [500, 200, 800, 500] })
  await s.drag([250, 300], [650, 350])
  await expect.poll(async () => groupsOf(await s.saved())[s.ids[0]]).toBe('a')
})

test('describing opens once every sound is heard and grouped', async ({ page }, info) => {
  const at = [[250, 250], [300, 250], [350, 250], [650, 250], [700, 250], [750, 250]]
  const s = await open(page, info, at, { a: [200, 200, 400, 300], b: [600, 200, 800, 300] })
  const go = page.getByRole('button', { name: /Continue to describing/ })
  for (const [x, y] of at) {
    await expect(go).toBeDisabled()
    await s.click(x, y)
  }
  await go.click()
  await expect.poll(async () => (await s.saved()).stage).toBe('elicit')
  expect((await s.saved()).queue).toEqual(['a|b'])
  expect(s.errors).toEqual([])
})

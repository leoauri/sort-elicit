import { expect, test } from '@playwright/test'
import { inRect, roundedSdf } from '../../src/geometry.js'
import { open } from './session.js'

// Sounds just inside the corners and edges of a pen, just outside it, and
// between it and a pen nested in it.
const AT = [[200.5, 200.5], [599.5, 300], [598, 499], [400, 199.5], [399.5, 350], [30, 30]]
const PENS = { outer: [200, 200, 600, 500], inner: [400, 300, 500, 400] }

// How far each sound, as drawn, reaches over any outline (screen px; negative
// is clear of it).
async function overhang(page) {
  const { dots, pens } = await page.evaluate(() => {
    const n = (e, a) => Number(e.getAttribute(a))
    return {
      dots: [...document.querySelectorAll('svg.canvas .dot')].map((e) => {
        const [x, y, s] = e.getAttribute('transform').match(/-?[\d.]+(e-?\d+)?/g).map(Number)
        const mark = e.querySelector('.mark')
        return { x, y, rd: s * (n(mark, 'r') + parseFloat(getComputedStyle(mark).strokeWidth) / 2) }
      }),
      pens: [...document.querySelectorAll('svg.canvas .pen-body')].map((e) => ({
        r: { x0: n(e, 'x'), y0: n(e, 'y'), x1: n(e, 'x') + n(e, 'width'), y1: n(e, 'y') + n(e, 'height') }, rad: n(e, 'rx'),
      })),
    }
  })
  return dots.map((d, i) => Math.max(...pens.map(({ r, rad }) => {
    const { d: dist } = roundedSdf(d.x, d.y, r, rad)
    return d.rd + (inRect(...AT[i], r) ? dist : -dist)
  })))
}

for (const k of [3, 1, 0.3, 0.1]) test(`sounds are drawn on their own side of every outline at zoom ${k}`, async ({ page }, info) => {
  const s = await open(page, info, AT, PENS, { view: { x: 100, y: 100, k } })
  await expect(page.locator('.dot')).toHaveCount(6)
  for (const [i, over] of (await overhang(page)).entries())
    expect(over * k, `sound ${i} at ${AT[i]}`).toBeLessThanOrEqual(0.01)
  expect(s.errors).toEqual([])
})

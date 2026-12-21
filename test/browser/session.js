// Shared by the browser tests: opening a prepared session and waiting for it.
import { expect } from '@playwright/test'

// Open a session with the given sound positions ([x, y], up to six) and pens
// ({id: [x0, y0, x1, y1]}). The view is 1:1, so these are also pixels in the
// canvas. Sounds not given are put out of the way along the left. `extra` is more
// session state, or a function giving it from the sound ids.
export async function open(page, info, at, pens, extra = {}) {
  const pid = `${info.project.name}-${info.testId}-${info.retry}-${info.repeatEachIndex}`
  const url = `api/session/${pid}`
  const { sounds } = await (await page.request.get(url)).json()
  const ids = sounds.map((s) => s.id)
  const dots = Object.fromEntries(ids.map((id, i) => {
    const [x, y] = at[i] ?? [30, 100 + 60 * i]
    return [id, { x, y }]
  }))
  const state = {
    version: 1, stage: 'sort', dots, penCount: Object.keys(pens).length, hueBase: 0, played: [], hints: [],
    pens: Object.fromEntries(Object.entries(pens).map(([id, [x0, y0, x1, y1]], i) => [id, { x0, y0, x1, y1, hue: i * 90 }])),
    view: { x: 0, y: 0, k: 1 }, answers: {}, pairMeta: {}, pairs: [], queue: [], current: null, startedAt: 1,
    ...(typeof extra === 'function' ? extra(ids) : extra),
  }
  expect((await page.request.put(url, { data: { state, summary: {} } })).ok()).toBe(true)

  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`?p=${pid}`)
  const box = await page.locator('svg.canvas').boundingBox()
  return {
    ids, errors, before: state,
    saved: async () => (await (await page.request.get(url)).json()).state,
    // Press at `from`, go to `to` in `steps` mouse moves; `hold` runs before release.
    async drag(from, to, { steps = 5, hold } = {}) {
      await page.mouse.move(box.x + from[0], box.y + from[1])
      await page.mouse.down()
      await page.mouse.move(box.x + to[0], box.y + to[1], { steps })
      await hold?.()
      await page.mouse.up()
    },
    click: (x, y) => page.mouse.click(box.x + x, box.y + y),
  }
}

// Wait until nothing on the canvas has moved for 20 frames.
export async function rest(page) {
  const still = await page.evaluate(async () => {
    const look = () => [...document.querySelectorAll('svg.canvas .dot, svg.canvas .pen-body')]
      .map((e) => ['transform', 'x', 'y', 'width', 'height'].map((a) => e.getAttribute(a)).join()).join(';')
    let last = look(), quiet = 0
    for (const end = performance.now() + 4000; performance.now() < end;) {
      await new Promise(requestAnimationFrame)
      const now = look()
      quiet = now === last ? quiet + 1 : 0
      last = now
      if (quiet >= 20) return true
    }
    return false
  })
  expect(still, 'everything comes to rest').toBe(true)
}

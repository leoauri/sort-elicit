import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { open } from './session.js'

const AT = [[250, 250], [300, 250], [450, 250], [500, 250], [650, 250], [700, 250]]
const PENS = { a: [200, 200, 350, 300], b: [400, 200, 550, 300], c: [600, 200, 750, 300] }

// Look up events of one type in what the real server has written for this test
// (see server.js). Requests aren't intercepted: Playwright can miss those sent as
// a page closes.
function events(info) {
  const since = Date.now()
  const pid = `${info.project.name}-${info.testId}-${info.retry}-${info.repeatEachIndex}`
  return (type) => {
    const got = new Map()
    for (const d of fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith('sort-elicit-test-'))) {
      const file = path.join(os.tmpdir(), d, 'results', `${pid}.log.jsonl`)
      if (!fs.existsSync(file)) continue
      for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
        const e = JSON.parse(l)
        if (e.t >= since) got.set(`${e.run} ${e.n}`, e)
      }
    }
    return [...got.values()].filter((e) => e.type === type).sort((x, y) => x.t - y.t || x.n - y.n)
  }
}

test('playback and the moment all sounds have been heard are logged', async ({ page }, info) => {
  const got = events(info)
  const s = await open(page, info, AT, PENS, (ids) => ({ played: ids.slice(2) }))
  await s.click(...AT[0])
  await expect.poll(() => got('sound-end').length).toBe(1)
  expect(got('sound-end')[0]).toMatchObject({ sound: s.ids[0], completed: true })
  expect(got('sound-start')[0].duration).toBe(200)
  expect(got('all-heard')).toEqual([])
  await s.click(...AT[1])
  await expect.poll(() => got('all-heard').length).toBe(1)
  await s.click(...AT[0])
  await expect.poll(() => got('sound-end').length).toBe(3)
  expect(got('all-heard').length).toBe(1)
  expect(s.errors).toEqual([])
})

test('stretches without input are logged', async ({ page }, info) => {
  const got = events(info)
  const s = await open(page, info, AT, PENS)
  await page.mouse.move(100, 100)
  await expect.poll(() => got('idle').length, { timeout: 8000 }).toBeGreaterThan(0)
  await page.mouse.move(150, 150)
  await expect.poll(() => got('active').length).toBeGreaterThan(0)
  expect(got('active')[0].ms).toBeGreaterThanOrEqual(2000)
  expect(s.errors).toEqual([])
})

test('losing focus, hiding and closing the page are logged', async ({ page }, info) => {
  const got = events(info)
  await open(page, info, AT, PENS)
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'))
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => got('visibility').map((e) => e.visible)).toEqual([false])
  expect(got('focus').at(-1).focused).toBe(false)
})

test('pausing blocks the page, lasts through a reload, and is logged', async ({ page }, info) => {
  const got = events(info)
  const s = await open(page, info, AT, PENS, (ids) => ({ played: ids }))
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await s.click(...AT[0])
  await expect.poll(async () => !!(await s.saved()).pausedAt).toBe(true)
  await page.reload()
  await page.getByRole('button', { name: 'Resume' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(() => got('resume').length).toBe(1)
  expect(got('pause').length).toBe(1)
  expect(got('resume')[0].ms).toBeGreaterThan(0)
  expect(got('play')).toEqual([])

  await page.getByRole('button', { name: /Continue to describing/ }).click()
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(s.errors).toEqual([])
})

test('events just before the page closes reach the server', async ({ page }, info) => {
  const got = events(info)
  const s = await open(page, info, AT, PENS)
  await s.click(...AT[0])
  await page.goto('about:blank')
  await expect.poll(() => got('page-hide').length).toBe(1)
  expect(got('play').length).toBe(1)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { edgeDist } from '../../src/geometry.js'
import { homeOf, nearestSpot, settle, stepAlong, wayTo } from '../../src/push.js'
import { seeded } from '../random.js'

const M = 14

// Walk from p to the goal as the sorting stage does, at 60 frames a second.
function walk(p, goal, pens, active) {
  const home = homeOf(p.x, p.y, pens)
  const free = (c) => homeOf(c.x, c.y, pens) === home && active.every((r) => edgeDist(c.x, c.y, r) >= M * 0.999)
  const way = wayTo(goal, active, M, free)
  for (let i = 0; i < 1000; i++) {
    const d = Math.hypot(goal.x - p.x, goal.y - p.y)
    if (d < 1e-9) return { end: 'arrived', p }
    const next = stepAlong(p, way, Math.max(d * 8, 150) / 60, free)
    if (!next) return { end: 'stopped', p }
    assert.ok(free(next), 'every step is free')
    p = next
  }
  return { end: 'never rests', p }
}

test('a sound gets from any side of a pen to any other', () => {
  const pen = { x0: 0, y0: 0, x1: 300, y1: 200 }
  const spots = []
  for (const f of [0.05, 0.3, 0.7, 0.95])
    spots.push([300 * f, -M], [300 * f, 200 + M], [-M, 200 * f], [300 + M, 200 * f])
  for (const [x, y] of spots) for (const [gx, gy] of spots)
    assert.equal(walk({ x, y }, { x: gx, y: gy }, { pen }, [pen]).end, 'arrived', `${[x, y]} -> ${[gx, gy]}`)
})

test('sounds always come to rest among random pens', () => {
  const rnd = seeded(1), R = (a, b) => a + rnd() * (b - a)
  let walks = 0, arrived = 0
  for (let t = 0; t < 3000; t++) {
    const pens = {}
    for (let i = 0; i <= t % 4; i++) {
      const x0 = R(0, 400), y0 = R(0, 400), r = { x0, y0, x1: x0 + R(24, 250), y1: y0 + R(24, 250) }
      if (Object.values(pens).every((q) => r.x0 > q.x1 + 12 || q.x0 > r.x1 + 12 || r.y0 > q.y1 + 12 || q.y0 > r.y1 + 12)) pens[i] = r
    }
    const active = Object.values(pens).filter((_, i) => i === 0 || rnd() < 0.4)
    const home = t % 2 ? 'outer' : null
    if (home) pens.outer = { x0: -R(5, 80), y0: -R(5, 80), x1: R(655, 730), y1: R(655, 730) }
    const spot = () => nearestSpot(R(-60, 700), R(-60, 700), home, pens, M)
    const p = spot(), goal = spot()
    if (!p || !goal) continue
    const { end } = walk(p, goal, pens, active)
    assert.notEqual(end, 'never rests', JSON.stringify({ p, goal, pens }))
    walks++
    if (end === 'arrived') arrived++
  }
  assert.ok(walks > 2500)
  assert.ok(arrived / walks > 0.95, `${arrived} of ${walks} arrived`) // the rest are held up by other pens
})

test('settle moves a covered sound to the nearest free spot in its own group', () => {
  const pens = { outer: { x0: 0, y0: 0, x1: 600, y1: 600 }, inner: { x0: 200, y0: 200, x1: 400, y1: 400 } }
  const dots = { covered: { x: 220, y: 300 }, own: { x: 300, y: 300 }, away: { x: 500, y: 500 } }
  const home = { covered: 'outer', own: 'inner', away: 'outer' }
  const res = settle(dots, pens, home, { margin: M, sep: 18, active: [pens.inner] })
  assert.deepEqual(res, { dots: { ...dots, covered: { x: 200 - M, y: 300 } }, stuck: [] })
})

test('settle reports a sound its group has no room for', () => {
  const pens = { outer: { x0: 0, y0: 0, x1: 100, y1: 100 }, inner: { x0: 1, y0: 1, x1: 99, y1: 99 } }
  const { stuck } = settle({ d: { x: 50, y: 50 } }, pens, { d: 'outer' }, { margin: M, active: [pens.inner] })
  assert.deepEqual(stuck, ['d'])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clearOf, cornerFit, roundedSdf } from '../../src/geometry.js'
import { seeded } from '../random.js'

const R = { x0: 0, y0: 0, x1: 100, y1: 60 }
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`)

test('roundedSdf measures to straight edges and to rounded corners', () => {
  near(roundedSdf(50, 5, R, 10).d, -5)
  near(roundedSdf(50, -5, R, 10).d, 5)
  near(roundedSdf(0, 0, R, 10).d, 10 * Math.SQRT2 - 10) // the square corner lies outside the curve
  near(roundedSdf(10 - 10 * Math.SQRT1_2, 10 - 10 * Math.SQRT1_2, R, 10).d, 0)
})

test('cornerFit gives the largest radius that leaves a point its clearance', () => {
  const rnd = seeded(1)
  for (let i = 0; i < 500; i++) {
    const x = 0.5 + rnd() * 20, y = 0.5 + rnd() * 20, c = Math.min(3, x, y)
    const rad = cornerFit(x, y, R, 3)
    if (rad > 30) continue // more than the rectangle can be rounded
    assert.ok(roundedSdf(x, y, R, rad).d <= -c + 1e-6, `${[x, y]} is clear at ${rad}`)
    // Where the curve is what limits it, any rounder is too round.
    if (x < rad - 0.1 && y < rad - 0.1 && Math.min(x, y) > 3.1)
      assert.ok(roundedSdf(x, y, R, rad + 0.1).d > -c, `${[x, y]} is not clear beyond ${rad}`)
  }
  assert.equal(cornerFit(-5, 5, R, 3), Infinity) // a point outside doesn't limit it
})

test('clearOf moves a disc in from edges and corners, and no further', () => {
  const rnd = seeded(2)
  const inside = [{ r: R, rad: 8 }]
  for (let i = 0; i < 500; i++) {
    const x = rnd() * 100, y = rnd() * 60
    const p = clearOf(x, y, 5, inside, [])
    assert.ok(roundedSdf(p.x, p.y, R, 8).d <= -5 + 1e-6, `${[x, y]} -> ${[p.x, p.y]}`)
    if (roundedSdf(x, y, R, 8).d <= -5) assert.deepEqual(p, { x, y })
  }
  assert.deepEqual(clearOf(50, 1, 5, inside, []), { x: 50, y: 5 })
})

test('clearOf keeps a disc between a pen and the pen inside it', () => {
  const inner = { x0: 20, y0: 20, x1: 80, y1: 40 }
  const p = clearOf(50, 19, 5, [{ r: R, rad: 8 }], [{ r: inner, rad: 8 }])
  near(p.x, 50)
  near(p.y, 15)
})

test('clearOf centres a disc in a pen too small for it', () => {
  assert.deepEqual(clearOf(1, 1, 50, [{ r: { x0: 0, y0: 0, x1: 10, y1: 6 }, rad: 2 }], []), { x: 5, y: 3 })
})

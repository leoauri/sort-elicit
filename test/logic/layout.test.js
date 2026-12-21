import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relation } from '../../src/geometry.js'
import { engulf, place } from '../../src/layout.js'
import { computeTree } from '../../src/model.js'
import { seeded } from '../random.js'

const rect = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 })
const SIZES = { pad: 24, gap: 12, margin: 14, sep: 18 }

// Drop pen `id` moved by (dx, dy), with the sounds directly in it.
function drop(id, dx, dy, pens, dots) {
  const tree = computeTree(dots, pens), r = pens[id]
  const carried = new Set(tree.members[id])
  const to = rect(r.x0 + dx, r.y0 + dy, r.x1 + dx, r.y1 + dy)
  const moved = Object.fromEntries(Object.entries(dots).map(([d, p]) => [d, carried.has(d) ? { x: p.x + dx, y: p.y + dy } : p]))
  const res = place({ id, pens: { ...pens, [id]: to }, moving: [id], carried, tree, dots: moved, ptr: { x: to.x0, y: to.y0 }, ...SIZES })
  return { ...res, before: tree, after: computeTree(res.dots, res.pens) }
}

test('a pen dropped on the edge of another goes into it, and that grows', () => {
  const pens = { a: rect(0, 0, 100, 100), b: rect(300, 0, 500, 200) }
  const res = drop('a', 250, 50, pens, { d: { x: 50, y: 50 }, e: { x: 450, y: 150 } })
  assert.equal(res.problem, null)
  assert.equal(res.after.parent.a, 'b')
  assert.equal(relation(res.pens.a, res.pens.b), 'inside')
  assert.deepEqual(res.after.dotPen, { d: 'a', e: 'b' })
})

test('drops keep every sound in its group and never leave pens overlapping', () => {
  const rnd = seeded(2)
  let done = 0
  for (let t = 0; t < 500; t++) {
    const pens = {}, dots = {}
    for (let i = 0; i < 6; i++) {
      const x = (i % 3) * 220 + rnd() * 40, y = Math.floor(i / 3) * 220 + rnd() * 40
      pens[`p${i}`] = rect(x, y, x + 60 + rnd() * 100, y + 60 + rnd() * 100)
      dots[`d${i}`] = { x: x + 30, y: y + 30 }
      dots[`loose${i}`] = { x: rnd() * 660, y: 420 + rnd() * 200 }
    }
    const res = drop('p0', rnd() * 600, rnd() * 500, pens, dots)
    if (res.problem) continue // refused: the stage puts everything back
    done++
    assert.deepEqual(res.after.dotPen, res.before.dotPen)
    const ids = Object.keys(pens)
    for (const a of ids) for (const b of ids) if (a !== b) assert.notEqual(relation(res.pens[a], res.pens[b]), 'overlap')
  }
  assert.ok(done > 450, `${done} of 500 drops went through`)
})

test('an outline takes in the groups it runs into, and only those', () => {
  const pens = { a: rect(100, 100, 200, 200), b: rect(400, 100, 500, 200), sub: rect(120, 120, 150, 150) }
  const res = engulf(rect(0, 0, 150, 150), null, { a: null, b: null, sub: 'a' }, pens, 24)
  assert.deepEqual(res, { taken: ['a'], rect: rect(0, 0, 224, 224) })
})

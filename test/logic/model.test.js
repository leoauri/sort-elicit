import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computeTree, pairsOf, sortIssues, syncElicitation } from '../../src/model.js'

const rect = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 })
// a holds d1, d2 and the sub-group s (d3); b holds d4; `empty` holds nothing.
const pens = { a: rect(0, 0, 200, 200), s: rect(100, 100, 180, 180), b: rect(300, 0, 400, 100), empty: rect(500, 0, 600, 100) }
const dots = { d1: { x: 20, y: 20 }, d2: { x: 50, y: 20 }, d3: { x: 140, y: 140 }, d4: { x: 350, y: 50 } }
const ids = Object.keys(dots)

test('sounds belong to the smallest pen around them', () => {
  const t = computeTree(dots, pens)
  assert.deepEqual(t.dotPen, { d1: 'a', d2: 'a', d3: 's', d4: 'b' })
  assert.deepEqual(t.parent, { a: null, s: 'a', b: null, empty: null })
  assert.deepEqual(t.groups.a.members, ['d1', 'd2', 'd3'])
  assert.deepEqual(t.groups['a/rest'].members, ['d1', 'd2'])
})

test('only siblings are compared, and empty pens are ignored', () => {
  assert.deepEqual(pairsOf(computeTree(dots, pens)).sort(), ['a/rest|s', 'a|b'])
})

test('sorting is done once every sound is heard, grouped, and some are together', () => {
  assert.deepEqual(sortIssues(computeTree(dots, pens), ids, ids), [])
  assert.deepEqual(sortIssues(computeTree(dots, pens), ids, ['d1', 'd2', 'd3'])[0].dots, ['d4'])
  assert.deepEqual(sortIssues(computeTree(dots, { a: pens.a }), ids, ids)[0].dots, ['d4'])
  assert.equal(sortIssues(computeTree(dots, { all: rect(-10, -10, 900, 900) }), ids, ids).length, 1)
})

test('on return, only pairs whose groups changed come back', () => {
  const t = computeTree(dots, pens)
  const answer = (key) => ({ sides: key.split('|').map((g) => ({ pen: g, members: t.groups[g].members, text: 'x' })) })
  const answers = Object.fromEntries(pairsOf(t).map((k) => [k, answer(k)]))
  const state = { answers, pairMeta: {}, queue: [], current: null }
  assert.deepEqual(syncElicitation(state, t).queue, [])
  // d2 moves from a to b: both pairs hold a group that changed.
  const moved = computeTree({ ...dots, d2: { x: 320, y: 20 } }, pens)
  assert.deepEqual(syncElicitation(state, moved).queue.sort(), ['a/rest|s', 'a|b'])
  // d1 and d2 swap places: no group changed.
  assert.deepEqual(syncElicitation(state, computeTree({ ...dots, d1: dots.d2, d2: dots.d1 }, pens)).queue, [])
})

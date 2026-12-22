// Placing a group that was dropped or drawn: a dropped group goes into a
// group it lands on, which grows to hold it; a drawn or resized group takes in
// the groups it runs into instead (see engulf). Groups in the way are pushed
// aside with everything in them. Sounds only ever change group by being dragged, so
// sounds the moved outlines cover are pushed out afterwards (see push.js).

import { grow, inRect, intersectionArea, moveRect, rectArea, relation, union, within } from './geometry.js'
import { computeTree } from './model.js'
import { settle } from './push.js'

const centre = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 })
const near = (a, b, gap) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap

// The group that rectangle M (placed among `ids`) should join. If M lands on
// groups (overlapping or covering them), it joins the innermost of them: the
// smallest under the pointer, else the one it covers most. Otherwise it joins
// the smallest group it lies inside, or none.
export function pickTarget(M, ids, pens, ptr) {
  const hits = ids.filter((q) => ['overlap', 'contains'].includes(relation(M, pens[q])))
  const hit = hits.filter((q) => !hits.some((o) => o !== q && relation(pens[o], pens[q]) === 'inside'))
  const bySize = (a, b) => rectArea(pens[a]) - rectArea(pens[b])
  if (hit.length) {
    const under = hit.filter((q) => inRect(ptr.x, ptr.y, pens[q])).sort(bySize)
    if (under.length) return under[0]
    return hit.sort((a, b) => intersectionArea(M, pens[b]) - intersectionArea(M, pens[a]) || bySize(a, b))[0]
  }
  return ids.filter((q) => relation(M, pens[q]) === 'inside').sort(bySize)[0] ?? null
}

// The groups that rectangle r, drawn or resized among the sub-groups of
// `parent` (null for the top level), takes in: every one of those it overlaps
// or covers, sub-groups and all. Returns them and r grown to hold them with
// `pad` to spare. `self` (the group being resized) is left out.
export function engulf(r, parent, treeParent, pens, pad, self = null) {
  const taken = Object.keys(pens).filter((q) => q !== self && (treeParent[q] ?? null) === parent &&
    ['overlap', 'contains'].includes(relation(r, pens[q])))
  let rect = r
  for (const q of taken) rect = union(rect, grow(pens[q], pad))
  return { taken, rect: { ...r, ...rect } }
}

// Make the rectangles agree with `parent` again after the pens in `dirty`
// changed: a parent grows to hold a child that pokes out (or comes within
// pad / 2 of its edge), and a sibling that a changed group runs into (or comes
// within `gap` of) is pushed away, sub-groups and all. Pinned pens never move.
// Only changed pens are checked, so the rest of the layout is left as it is.
// Returns the new rectangles, how far each pen was moved, and the changed pens.
export function resolve(pens, parent, { pad, gap, pinned, dirty, origin, maxIter = 300 }) {
  pens = { ...pens }
  const ids = Object.keys(pens)
  const kids = Object.fromEntries([[null, []], ...ids.map((q) => [q, []])])
  for (const q of ids) kids[parent[q] ?? null].push(q)
  const subtree = (q) => [q, ...kids[q].flatMap(subtree)]
  const shift = Object.fromEntries(ids.map((q) => [q, { dx: 0, dy: 0 }]))
  dirty = new Set(dirty)

  const moveTree = (q, dx, dy) => {
    for (const s of subtree(q)) {
      pens[s] = moveRect(pens[s], dx, dy)
      shift[s] = { dx: shift[s].dx + dx, dy: shift[s].dy + dy }
    }
    dirty.add(q)
  }

  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false
    for (const q of [...dirty]) {
      const p = parent[q] ?? null
      // A parent holds its children.
      if (p && !within(grow(pens[q], pad / 2), pens[p])) {
        pens[p] = { ...pens[p], ...union(pens[p], grow(pens[q], pad)) }
        dirty.add(p)
        changed = true
      }
      // Siblings keep apart: the one that isn't pinned, or else the one
      // farther from where the change started, makes way.
      for (const o of kids[p]) {
        if (o === q || !near(pens[q], pens[o], gap)) continue
        let [mover, other] = [o, q]
        if (pinned.has(o)) {
          if (pinned.has(q)) continue
          ;[mover, other] = [q, o]
        } else if (!pinned.has(q)) {
          const d = (r) => Math.hypot(centre(r).x - origin.x, centre(r).y - origin.y)
          if (d(pens[q]) > d(pens[o])) [mover, other] = [q, o]
        }
        const m = pens[mover], b = pens[other]
        const cm = centre(m), cb = centre(b)
        const dxPos = b.x1 + gap - m.x0, dxNeg = b.x0 - gap - m.x1
        const dyPos = b.y1 + gap - m.y0, dyNeg = b.y0 - gap - m.y1
        let dx = cm.x >= cb.x ? dxPos : dxNeg
        let dy = cm.y >= cb.y ? dyPos : dyNeg
        // The push direction is picked by centre alone, which can throw the
        // mover at a pinned sibling: that pair pushes it straight back, and
        // the loop oscillates to `maxIter`, so `place` refuses a drop that is
        // actually doable. When the chosen direction would do that, use the
        // opposite direction on the same axis (both clear the gap with `other`
        // equally). Only pinned siblings are checked: others can be pushed
        // aside by a later pair, and a pinned ancestor holds the mover by
        // design rather than running into it.
        const clear = (ddx, ddy) => !kids[p].some((s) =>
          s !== mover && s !== other && pinned.has(s) &&
          near(moveRect(m, ddx, ddy), pens[s], gap))
        if (Math.abs(dx) <= Math.abs(dy)) {
          if (!clear(dx, 0)) { const f = dx === dxPos ? dxNeg : dxPos; if (clear(f, 0)) dx = f }
          moveTree(mover, dx, 0)
        } else {
          if (!clear(0, dy)) { const f = dy === dyPos ? dyNeg : dyPos; if (clear(0, f)) dy = f }
          moveTree(mover, 0, dy)
        }
        changed = true
      }
    }
    if (!changed) break
  }
  return { pens, shift, dirty: [...dirty] }
}

// Place pen `id` (already at its new rectangle in `pens`), with the pens in
// `moving` (its sub-groups) and the sounds in `carried` coming along. `tree`
// is the grouping before; `dots` the sound positions now. Returns the new
// pens and dots, the group it joined, what else changed, and a problem if it
// can't be done without changing some other sound's or group's membership.
// `join` gives the group it goes into (a drawn or resized group), else it is
// picked by where it was dropped. The groups in `taken` become its sub-groups
// (it already holds them) and stay where they are.
export function place({ id, pens, moving, carried, tree, dots, ptr, pad, gap, margin, sep, join, taken = [] }) {
  const M = pens[id]
  const others = Object.keys(pens).filter((q) => !moving.includes(q))
  const target = join !== undefined ? join : pickTarget(M, others, pens, ptr)
  const parent = { ...tree.parent, [id]: target }
  for (const q of taken) parent[q] = id
  const pinned = new Set([...moving, ...taken])
  for (let q = target; q; q = parent[q]) pinned.add(q)

  const r = resolve(pens, parent, { pad, gap, pinned, dirty: [id], origin: centre(M) })
  const home = tree.dotPen
  const moved = {}
  for (const [d, p] of Object.entries(dots)) {
    const s = !carried.has(d) && home[d] && r.shift[home[d]]
    moved[d] = s && (s.dx || s.dy) ? { x: p.x + s.dx, y: p.y + s.dy } : p
  }
  const active = r.dirty.map((q) => r.pens[q])
  const settled = settle(moved, r.pens, home, { margin, sep, active, fixed: carried })

  const t = computeTree(settled.dots, r.pens)
  const ids = Object.keys(r.pens)
  let problem = null
  if (ids.some((a) => ids.some((b) => a < b && relation(r.pens[a], r.pens[b]) === 'overlap')) ||
      ids.some((q) => (t.parent[q] ?? null) !== (parent[q] ?? null)))
    problem = 'Couldn’t make room for the pen there: try dropping it somewhere with more space'
  else if (settled.stuck.length || Object.keys(dots).some((d) => (t.dotPen[d] ?? null) !== (home[d] ?? null)))
    problem = 'No room for the sounds around it there: try somewhere with more space'

  return {
    pens: r.pens, dots: settled.dots, target, problem, shift: r.shift,
    changed: r.dirty.filter((q) => q !== id),
  }
}

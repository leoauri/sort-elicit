// Keeping sounds in the group they were put in. Only dragging a sound changes
// its group: outlines that are drawn, moved or grown push sounds out of their
// way instead of taking them in.

import { edgeDist, grow, inRect, rectArea, segmentHits } from './geometry.js'

// The smallest pen containing the point, or null.
export function homeOf(x, y, pens) {
  let best = null, area = Infinity
  for (const [id, r] of Object.entries(pens)) {
    if (!inRect(x, y, r)) continue
    const a = rectArea(r)
    if (a < area) { best = id; area = a }
  }
  return best
}

// The nearest point to (x, y) whose smallest containing pen is `home`, that
// stays `margin` clear of every outline and `sep` clear of the sounds in
// `near`. For rectangles alone the nearest such point has each coordinate
// either unchanged or at an outline ± margin, so trying those combinations
// finds it exactly; offsets from nearby sounds are tried as well.
export function nearestSpot(x, y, home, pens, margin, near = [], sep = 0) {
  const rects = Object.values(pens)
  const xs = [x], ys = [y]
  for (const r of rects) {
    xs.push(r.x0 - margin, r.x0 + margin, r.x1 - margin, r.x1 + margin)
    ys.push(r.y0 - margin, r.y0 + margin, r.y1 - margin, r.y1 + margin)
  }
  if (sep) for (const o of near) xs.push(o.x - sep, o.x + sep), ys.push(o.y - sep, o.y + sep)
  const ok = (cx, cy) =>
    homeOf(cx, cy, pens) === home && rects.every((r) => edgeDist(cx, cy, r) >= margin * 0.999) &&
    (!sep || near.every((o) => Math.hypot(cx - o.x, cy - o.y) >= sep * 0.999))
  let best = null, bestD = Infinity
  for (const cx of xs) {
    const ddx = (cx - x) ** 2
    if (ddx >= bestD) continue
    for (const cy of ys) {
      const d = ddx + (cy - y) ** 2
      if (d < bestD && ok(cx, cy)) { best = { x: cx, y: cy }; bestD = d }
    }
  }
  return best
}

// Move every sound that is no longer in its home pen (or sits on one of the
// `active` outlines) to the nearest free spot in its home pen. `home` maps
// sound ids to pen ids (or null); sounds in `fixed` are left alone. Returns
// the new positions and the sounds for which no spot was found. Pushed sounds
// keep `sep` from other sounds where there is room.
export function settle(dots, pens, home, { margin, sep = 0, active = [], fixed = new Set() }) {
  const out = { ...dots }
  const stuck = []
  for (const [id, { x, y }] of Object.entries(dots)) {
    if (fixed.has(id)) continue
    const misplaced = homeOf(x, y, pens) !== (home[id] ?? null)
    const crowded = active.some((r) => edgeDist(x, y, r) < margin)
    if (!misplaced && !crowded) continue
    const h = home[id] ?? null
    const reach = margin * 4 + sep * 4 + Math.max(...active.map((r) => Math.max(r.x1 - r.x0, r.y1 - r.y0)), 0)
    const near = Object.entries(out)
      .filter(([o, p]) => o !== id && Math.abs(p.x - x) < reach && Math.abs(p.y - y) < reach)
      .map(([, p]) => p)
    const spot = nearestSpot(x, y, h, pens, margin, near, sep) ??
      nearestSpot(x, y, h, pens, margin) ?? nearestSpot(x, y, h, pens, margin * 0.1)
    if (spot) out[id] = spot
    else if (misplaced) stuck.push(id)
  }
  return { dots: out, stuck }
}

// Shortest way to `goal` round the rectangles in `active`, for a sound that
// has to stay `margin` clear of them. The way bends only at the corners of the
// rectangles grown by the margin; those that aren't `free` are left out.
// Returns a function giving, for a point, the next point to head for and the
// distance left. Where there is no way through, that is the goal itself, and
// the distance counts as longer than any real way.
export function wayTo(goal, active, margin, free) {
  const NO_WAY = 1e9
  // A rectangle that holds the goal holds the sound too: not an obstacle.
  const walls = active.filter((r) => !inRect(goal.x, goal.y, r))
  const blocks = walls.map((r) => grow(r, margin * 0.998)) // a little less, so moving along the margin is clear
  const sees = (p, q) => !blocks.some((r) => segmentHits(p, q, r))
  const len = (p, q) => Math.hypot(q.x - p.x, q.y - p.y)
  // Distances to the goal from each corner, nearest first (Dijkstra).
  const done = [{ at: goal, left: 0 }]
  let open = walls.flatMap((r) => {
    const g = grow(r, margin)
    return [[g.x0, g.y0], [g.x1, g.y0], [g.x1, g.y1], [g.x0, g.y1]].map(([x, y]) => ({ at: { x, y }, left: Infinity }))
  }).filter((n) => free(n.at))
  for (let last = done[0]; open.length; done.push(last)) {
    for (const n of open) if (last.left + len(n.at, last.at) < n.left && sees(n.at, last.at)) n.left = last.left + len(n.at, last.at)
    last = open.reduce((a, b) => (b.left < a.left ? b : a))
    if (last.left === Infinity) break
    open = open.filter((n) => n !== last)
  }
  return (p) => {
    let next = goal, left = Infinity
    for (const n of done) {
      const l = n.left + len(p, n.at)
      // At a corner already: head for the one after it.
      if (l < left && (n.at === goal || len(p, n.at) > 1e-9) && sees(p, n.at)) { next = n.at; left = l }
    }
    return left < Infinity ? { next, left } : { next: goal, left: NO_WAY + len(p, goal) }
  }
}

// One step of at most `len` from p along the way `way` (see wayTo), or along
// one axis only where that is blocked, or null if neither is possible. Every
// step must shorten the way left, so a sound can never go back and forth.
export function stepAlong(p, way, len, free) {
  const { next, left } = way(p)
  const d = Math.hypot(next.x - p.x, next.y - p.y)
  if (d < 1e-9) return null
  const f = Math.min(1, len / d)
  const c = f === 1 ? next : { x: p.x + (next.x - p.x) * f, y: p.y + (next.y - p.y) * f }
  const gain = Math.min(len, d) * 1e-3
  return [c, { x: c.x, y: p.y }, { x: p.x, y: c.y }].find((q) => free(q) && left - way(q).left > gain) ?? null
}

// Keeping sounds in the group they were put in. Only dragging a sound changes
// its group: outlines that are drawn, moved or grown push sounds out of their
// way instead of taking them in.

import { edgeDist, inRect, rectArea } from './geometry.js'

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

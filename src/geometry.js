// Rectangle helpers. A pen is an axis-aligned rectangle {x0, y0, x1, y1} with
// x0 < x1 and y0 < y1.

export const rectOf = (ax, ay, bx, by) => ({
  x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by),
})

export const rectArea = (r) => (r.x1 - r.x0) * (r.y1 - r.y0)

export const inRect = (x, y, r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1

export const grow = (r, m) => ({ x0: r.x0 - m, y0: r.y0 - m, x1: r.x1 + m, y1: r.y1 + m })

export const union = (a, b) => ({
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
})

export const moveRect = (r, dx, dy) => ({ ...r, x0: r.x0 + dx, y0: r.y0 + dy, x1: r.x1 + dx, y1: r.y1 + dy })

// a lies within b (edges may touch).
export const within = (a, b) => a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1

const intersects = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

// How rectangle a relates to rectangle b: 'inside' (a within b), 'contains'
// (b within a), 'disjoint', or 'overlap' (partial).
export function relation(a, b) {
  if (!intersects(a, b)) return 'disjoint'
  if (within(a, b)) return 'inside'
  if (within(b, a)) return 'contains'
  return 'overlap'
}

export function intersectionArea(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
  return w > 0 && h > 0 ? w * h : 0
}

// Distance from a point to the rectangle's outline (inside or outside).
export function edgeDist(x, y, r) {
  const dx = Math.max(r.x0 - x, 0, x - r.x1)
  const dy = Math.max(r.y0 - y, 0, y - r.y1)
  if (dx || dy) return Math.hypot(dx, dy)
  return Math.min(x - r.x0, r.x1 - x, y - r.y0, r.y1 - y)
}

export function bbox(points) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of points) {
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  return { x0, y0, x1, y1 }
}

export const corners = (r) => [[r.x0, r.y0], [r.x1, r.y1]]

// Whether the segment from p to q passes through the rectangle (Liang–Barsky).
export function segmentHits(p, q, r) {
  let t0 = 0, t1 = 1
  const dx = q.x - p.x, dy = q.y - p.y
  for (const [num, den] of [[p.x - r.x0, -dx], [r.x1 - p.x, dx], [p.y - r.y0, -dy], [r.y1 - p.y, dy]]) {
    if (den === 0) { if (num < 0) return false; continue }
    const t = num / den
    if (den < 0) { if (t > t1) return false; if (t > t0) t0 = t }
    else { if (t < t0) return false; if (t < t1) t1 = t }
  }
  return t0 < t1
}

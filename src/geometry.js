// Polygon helpers. A polygon is an array of [x, y] points, implicitly closed.

export function pointInPoly(x, y, poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

export function polyArea(poly) {
  let a = 0
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1])
  return Math.abs(a / 2)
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

const boxesTouch = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1

function cross(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

function segmentsCross(p1, p2, p3, p4) {
  const d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2)
  const d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function edgesCross(A, B) {
  for (let i = 0, j = A.length - 1; i < A.length; j = i++) {
    const ea = bbox([A[i], A[j]])
    for (let k = 0, l = B.length - 1; k < B.length; l = k++) {
      if (!boxesTouch(ea, bbox([B[k], B[l]]))) continue
      if (segmentsCross(A[j], A[i], B[l], B[k])) return true
    }
  }
  return false
}

// How polygon A relates to polygon B: 'inside' (A within B), 'contains'
// (B within A), 'disjoint', or 'overlap' (partial).
export function relation(A, B) {
  if (!boxesTouch(bbox(A), bbox(B))) return 'disjoint'
  if (edgesCross(A, B)) return 'overlap'
  const aInB = A.filter(([x, y]) => pointInPoly(x, y, B)).length
  const bInA = B.filter(([x, y]) => pointInPoly(x, y, A)).length
  if (aInB === A.length && bInA === 0) return 'inside'
  if (bInA === B.length && aInB === 0) return 'contains'
  if (aInB === 0 && bInA === 0) return 'disjoint'
  return 'overlap'
}

// Ramer–Douglas–Peucker simplification.
export function simplify(points, tol) {
  if (points.length < 3) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()
    const [ax, ay] = points[s], [bx, by] = points[e]
    const len = Math.hypot(bx - ax, by - ay) || 1
    let best = -1, bestD = tol
    for (let i = s + 1; i < e; i++) {
      const [px, py] = points[i]
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len
      if (d > bestD) { bestD = d; best = i }
    }
    if (best >= 0) {
      keep[best] = 1
      stack.push([s, best], [best, e])
    }
  }
  return points.filter((_, i) => keep[i])
}

// Simplify a closed loop: split at the point farthest from the start, since
// RDP measures distance from the chord between the endpoints.
export function simplifyClosed(points, tol) {
  if (points.length < 4) return points
  const [x0, y0] = points[0]
  let far = 0, best = -1
  points.forEach(([x, y], i) => {
    const d = Math.hypot(x - x0, y - y0)
    if (d > best) { best = d; far = i }
  })
  const a = simplify(points.slice(0, far + 1), tol)
  const b = simplify([...points.slice(far), points[0]], tol)
  return [...a, ...b.slice(1, -1)]
}

// One pass of Chaikin corner cutting on a closed polygon.
export function chaikin(poly) {
  const out = []
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length]
    out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1])
  }
  return out
}

export const polyPath = (poly) => 'M' + poly.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L') + 'Z'

export const translate = (poly, dx, dy) => poly.map(([x, y]) => [x + dx, y + dy])

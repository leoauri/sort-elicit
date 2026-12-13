import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { bbox, cornerFit, corners, edgeDist, inRect, roundedEdgeDist, clearOf, grow, moveRect, rectArea, rectOf, segmentHits } from './geometry.js'
import { computeTree, sortIssues } from './model.js'
import { homeOf, nearestSpot, settle } from './push.js'
import { engulf, place } from './layout.js'
import { penFill, penStroke } from './colors.js'

const CLICK_SLOP = 4 // px of movement before a press counts as a drag
const MARGIN = 14 // px kept clear between a pushed sound and any outline
const PAD = 24 // px a group grows by around a group dropped into it
const GAP = 12 // px kept between sibling groups pushed apart
const SEP = 18 // px kept between a pushed sound and other sounds, where there is room
const STEP = 6 // px: a dragged or drawn group moves in steps this small, so it sweeps sounds along
const RETURN_RATE = 8 // per second: how quickly a pushed sound heads back to its spot
const RETURN_MIN = 150 // px/s: the slowest it heads back, so it arrives
const CORNER = 8 // px: how rounded a group's corners are
const DOT_ROOM = 12 // px from an outline a sound needs to be drawn at full size
const DOT_MIN = 0.3 // smallest a sound is drawn, as a fraction of full size
const LABEL_ROOM = 34 // px from an outline a sound needs to show its label
// Touch screens get larger targets.
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches
const HIT = COARSE ? 19 : 12 // px: radius that takes hold of a pen's grip or buttons
const GRIP_R = COARSE ? 15 : 12 // px: drawn radius of the grip
const BTN_R = COARSE ? 13 : 10 // px: drawn radius of the remove and shrink buttons
// Along the top edge, from the top-left corner (where the grip sits): where
// the remove and shrink buttons go, and the outline width each needs. The
// grip and buttons sit the same gap apart, about wide enough on touch that
// their tap areas don't overlap.
const TAB_GAP = COARSE ? 12 : 6
const TAB_X = { del: GRIP_R + TAB_GAP + BTN_R }
TAB_X.shrink = TAB_X.del + 2 * BTN_R + TAB_GAP
const TAB_ROOM = { del: TAB_X.del + 16, shrink: TAB_X.shrink + 16 }
const EDGE_GRAB = COARSE ? 20 : 10 // px from an outline that a drag resizes that side
const MIN_PEN = 24 // px: the smallest a group can be drawn or resized to
const clampK = (k) => Math.min(40, Math.max(0.05, k))

// Hints shown one at a time, in order, each until it has been done once.
// `nest` waits until there are two groups to nest.
const HINTS = [
  ['zoom', 'Pinch to zoom'],
  ['play', 'Click a sound to hear it'],
  ['draw', 'Drag to draw a pen'],
  ['group', 'Drag sounds into pens to group them'],
  ['resize', 'Drag a pen\u2019s edge to resize it'],
  ['nest', 'Draw a pen around others or drag a pen by its handle into another to nest'],
]

function zoomAt(v, sx, sy, f) {
  const k = clampK(v.k * f)
  return { k, x: sx - ((sx - v.x) * k) / v.k, y: sy - ((sy - v.y) * k) / v.k }
}

export function SortStage({ state, update, tree, sounds, play, playing, log, onContinue }) {
  const svgRef = useRef()
  const ix = useRef(null) // the gesture in progress
  const pointers = useRef(new Map())
  const space = useRef(false)
  const [draft, setDraft] = useState(null)
  const [flash, setFlash] = useState(null)
  const stateRef = useRef(state)
  stateRef.current = state
  // Sounds pushed aside by a group being drawn or dragged, and where they
  // came from. While the gesture lasts (and until they have settled after
  // it), each heads back to its spot whenever the group no longer blocks it.
  // { anchors: {id: {x, y}}, home: {id: pen}, fixed: Set, active: [rect],
  //   pens, dots, gesture: bool }
  const drift = useRef(null)
  const raf = useRef(0)
  const view = state.view ?? { x: 0, y: 0, k: 1 }

  // Mark hint `key` as done (it is kept with the session).
  const did = (key) => update((s) => (s.hints ?? []).includes(key) ? {} : { hints: [...(s.hints ?? []), key] })

  const setView = (fn) => update((s) => ({ view: fn(s.view ?? { x: 0, y: 0, k: 1 }) }))

  const say = (text) => {
    setFlash({ text, t: Date.now() })
  }
  useEffect(() => {
    if (!flash) return
    const h = setTimeout(() => setFlash(null), 3000)
    return () => clearTimeout(h)
  }, [flash])

  const local = (e) => {
    const r = svgRef.current.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const toWorld = (v, p) => [(p.x - v.x) / v.k, (p.y - v.y) / v.k]

  function fit() {
    const s = stateRef.current
    const pts = [...Object.values(s.dots).map((d) => [d.x, d.y]), ...Object.values(s.pens).flatMap(corners)]
    const b = bbox(pts)
    const r = svgRef.current.getBoundingClientRect()
    const pad = 60
    const w = Math.max(b.x1 - b.x0, 1), h = Math.max(b.y1 - b.y0, 1)
    const k = clampK(Math.min((r.width - 2 * pad) / w, (r.height - 2 * pad) / h, 3))
    update(() => ({ view: { k, x: r.width / 2 - ((b.x0 + b.x1) / 2) * k, y: r.height / 2 - ((b.y0 + b.y1) / 2) * k } }))
  }

  useLayoutEffect(() => {
    if (!state.view) fit()
  }, [])

  // Wheel: trackpad pinch (ctrl+wheel) zooms, scrolling pans. Safari pinch
  // arrives as gesture events.
  useEffect(() => {
    const svg = svgRef.current
    const onWheel = (e) => {
      e.preventDefault()
      const p = local(e)
      if (e.ctrlKey || e.metaKey) { setView((v) => zoomAt(v, p.x, p.y, Math.exp(-e.deltaY * 0.01))); did('zoom') }
      else {
        const m = e.deltaMode === 1 ? 16 : 1
        setView((v) => ({ ...v, x: v.x - e.deltaX * m, y: v.y - e.deltaY * m }))
      }
    }
    let gk = 1
    const onGStart = (e) => { e.preventDefault(); gk = 1 }
    const onGChange = (e) => {
      e.preventDefault()
      const p = local(e)
      const f = e.scale / gk
      gk = e.scale
      setView((v) => zoomAt(v, p.x, p.y, f))
      did('zoom')
    }
    const onKey = (e) => {
      if (e.target.closest?.('input, textarea')) return
      if (e.code === 'Space') { space.current = e.type === 'keydown'; e.preventDefault() }
      if (e.code === 'Escape' && ix.current?.kind === 'draw') { ix.current = null; cancelDraw() }
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    // Safari's edge swipe for back/forward ignores touch-action; refusing the
    // touch outright keeps it from taking over a drag. Pointer events still come.
    const onTouch = (e) => e.preventDefault()
    svg.addEventListener('touchstart', onTouch, { passive: false })
    const stopDrift = () => cancelAnimationFrame(raf.current)
    svg.addEventListener('gesturestart', onGStart)
    svg.addEventListener('gesturechange', onGChange)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      svg.removeEventListener('wheel', onWheel)
      svg.removeEventListener('touchstart', onTouch)
      svg.removeEventListener('gesturestart', onGStart)
      svg.removeEventListener('gesturechange', onGChange)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      stopDrift()
    }
  }, [])

  // Drop the gesture in progress: whatever it changed is put back.
  function abort() {
    const I = ix.current
    ix.current = null
    if (I?.kind === 'draw') cancelDraw()
    if (I?.kind === 'pen') I.moved ? revertPen(I) : endDrift(I.startPens, [])
  }

  function capture(e) {
    // A first finger down means no other is: pointers still listed were lost
    // without an up or cancel (e.g. to a system gesture) and would otherwise
    // turn this touch into a pinch.
    if (e.isPrimary && pointers.current.size) { abort(); pointers.current.clear() }
    svgRef.current.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, local(e))
  }

  // Start tracking pushed sounds for a new gesture. Sounds still on their way
  // back from the last one keep their spots.
  function beginDrift(home, fixed) {
    const s = stateRef.current
    const anchors = { ...s.dots }
    const prev = drift.current
    if (prev) for (const [d, a] of Object.entries(prev.anchors)) if (a && !fixed.has(d)) anchors[d] = a
    drift.current = { anchors, home, fixed, active: [], pens: s.pens, dots: s.dots, gesture: true }
    cancelAnimationFrame(raf.current)
    let last = null
    const tick = (t) => {
      const dt = last === null ? 0 : Math.min(0.05, (t - last) / 1000)
      last = t
      const moved = driftStep(dt)
      if (drift.current && (drift.current.gesture || moved)) raf.current = requestAnimationFrame(tick)
      else drift.current = null
    }
    raf.current = requestAnimationFrame(tick)
  }

  // Move each pushed sound a step towards its spot or, while the group being
  // drawn or dragged covers that, towards the nearest free point to it. Steps
  // must keep the sound in its group and clear of that group. A sound with
  // the group between it and its goal goes round the group's nearer side;
  // blocked otherwise, it slides along the outline (outlines are axis
  // aligned, so moving on one axis alone does that).
  function driftStep(dt) {
    const G = drift.current
    if (!G || !dt) return !!G
    const k = stateRef.current.view?.k ?? 1
    const margin = MARGIN / k
    const free = (d, c) => homeOf(c.x, c.y, G.pens) === (G.home[d] ?? null) && G.active.every((r) => edgeDist(c.x, c.y, r) >= margin * 0.999)
    if (G.goalsFor !== G.pens || G.goalsK !== k) { G.goals = goals(G, free, margin, SEP / k); G.goalsFor = G.pens; G.goalsK = k }
    const goalOf = (d) => G.goals[d]
    const changed = {}
    for (const [d, a] of Object.entries(G.anchors)) {
      if (!a || G.fixed.has(d)) continue
      const goal = goalOf(d)
      if (!goal) continue
      const p = G.dots[d]
      const dist = Math.hypot(goal.x - p.x, goal.y - p.y)
      if (dist < 1e-9) continue
      const len = Math.min(dist, Math.max(dist * RETURN_RATE * dt, (RETURN_MIN / k) * dt))
      const c = len >= dist ? goal : { x: p.x + ((goal.x - p.x) * len) / dist, y: p.y + ((goal.y - p.y) * len) / dist }
      const tries = [c]
      const wall = G.active.map((r) => grow(r, margin * 0.999)).find((r) => segmentHits(p, goal, r))
      if (wall) {
        const step = Math.min(len, (RETURN_MIN / k) * dt * 3)
        if (p.x > wall.x0 && p.x < wall.x1) {
          const side = Math.abs(p.x - wall.x0) < Math.abs(wall.x1 - p.x) ? wall.x0 - 1e-6 : wall.x1 + 1e-6
          tries.push({ x: p.x + Math.sign(side - p.x) * Math.min(step, Math.abs(side - p.x)), y: p.y })
        } else if (p.y > wall.y0 && p.y < wall.y1) {
          const side = goal.y < (wall.y0 + wall.y1) / 2 ? wall.y0 - 1e-6 : wall.y1 + 1e-6
          tries.push({ x: p.x, y: p.y + Math.sign(side - p.y) * Math.min(step, Math.abs(side - p.y)) })
        }
      }
      tries.push({ x: c.x, y: p.y }, { x: p.x, y: c.y })
      const next = tries.find((q) => (q.x !== p.x || q.y !== p.y) && free(d, q))
      if (next) changed[d] = next
    }
    if (!Object.keys(changed).length) return false
    G.dots = { ...G.dots, ...changed }
    update((s) => ({ dots: { ...s.dots, ...changed } }))
    return true
  }

  // Where each pushed sound heads: its own spot if the outlines leave it
  // free, else the nearest free point to it that keeps `sep` from where the
  // other sounds are or are heading (if there is room for that).
  function goals(G, free, margin, sep) {
    const out = {}, taken = []
    const later = []
    for (const [d, a] of Object.entries(G.anchors)) {
      if (!a || G.fixed.has(d)) taken.push(G.dots[d])
      else if (free(d, a)) { out[d] = a; taken.push(a) }
      else later.push([d, a])
    }
    const reach = margin * 4 + sep * 4 + Math.max(0, ...G.active.map((r) => Math.max(r.x1 - r.x0, r.y1 - r.y0)))
    for (const [d, a] of later) {
      const h = G.home[d] ?? null
      const near = taken.filter((p) => Math.abs(p.x - a.x) < reach && Math.abs(p.y - a.y) < reach)
      out[d] = nearestSpot(a.x, a.y, h, G.pens, margin, near, sep) ?? nearestSpot(a.x, a.y, h, G.pens, margin)
      if (out[d]) taken.push(out[d])
    }
    return out
  }

  // The gesture is over; pushed sounds still settle back if they can.
  function endDrift(pens, active) {
    const G = drift.current
    if (!G) return
    G.pens = pens
    G.active = active
    G.gesture = false
  }

  function startPinch() {
    const [a, b] = [...pointers.current.values()]
    const I = ix.current
    if (I?.kind === 'draw') cancelDraw()
    if (I?.kind === 'pen') I.moved ? revertPen(I) : endDrift(I.startPens, [])
    ix.current = {
      kind: 'pinch',
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      v: view,
    }
  }

  const onBgDown = (e) => {
    capture(e)
    if (pointers.current.size === 2) return startPinch()
    if (pointers.current.size > 2) return
    const p = local(e)
    if (e.button === 1 || e.button === 2 || space.current) {
      ix.current = { kind: 'pan', start: p, v: view }
      return
    }
    if (e.button !== 0) return
    const w = toWorld(view, p)
    const s = stateRef.current
    const t = computeTree(s.dots, s.pens)
    // It goes into the group it was started in, and takes in the groups there
    // that it runs into.
    ix.current = { kind: 'draw', start: w, end: w, startPens: s.pens, tree: t, parent: homeOf(...w, s.pens), taken: [] }
    beginDrift(t.dotPen, new Set())
  }

  // The outline drawn from the start to `end`, grown round the groups it runs
  // into (see layout.engulf).
  const drawnRect = (I, end) => engulf(rectOf(...I.start, ...end), I.parent, I.tree.parent, I.startPens, PAD / view.k)

  // Grow the outline being drawn towards `end` in small steps, pushing the
  // sounds it covers aside as it goes (but not the groups it takes in).
  function drawTo(I, end) {
    const G = drift.current
    const k = view.k
    const n = Math.max(1, Math.ceil((Math.hypot(end[0] - I.end[0], end[1] - I.end[1]) * k) / STEP))
    let dots = G.dots, r
    for (let i = 1; i <= n; i++) {
      const e = drawnRect(I, [I.end[0] + ((end[0] - I.end[0]) * i) / n, I.end[1] + ((end[1] - I.end[1]) * i) / n])
      r = e.rect
      I.taken = e.taken
      const pens = { ...I.startPens, ' draft': r }
      dots = settle(dots, pens, G.home, { margin: MARGIN / k, sep: SEP / k, active: [r] }).dots
      G.pens = pens
      G.active = [r]
    }
    I.end = end
    G.dots = dots
    setDraft(r)
    update(() => ({ dots }))
  }

  // Drop the outline being drawn: the sounds it pushed wander back.
  function cancelDraw() {
    const I = ix.current?.kind === 'draw' ? ix.current : null
    setDraft(null)
    endDrift(I?.startPens ?? stateRef.current.pens, [])
  }

  const onDotDown = (id) => (e) => {
    e.stopPropagation()
    if (e.button !== 0) return
    capture(e)
    if (pointers.current.size > 1) return startPinch()
    if (drift.current) drift.current.anchors[id] = null // dragged by hand: no longer heading back
    ix.current = { kind: 'dot', id, start: local(e), orig: { ...stateRef.current.dots[id] }, moved: false, dx: 0, dy: 0 }
  }

  const onPenDown = (id) => (e) => {
    e.stopPropagation()
    if (e.button !== 0) return
    capture(e)
    if (pointers.current.size > 1) return startPinch()
    const isDesc = (q) => { for (let p = q; p; p = tree.parent[p]) if (p === id) return true; return false }
    const s = stateRef.current
    const t = computeTree(s.dots, s.pens)
    const sides = e.currentTarget.classList.contains('pen-edge') && sidesAt(s.pens[id], local(e))
    if (sides) {
      // Resize: the group alone changes; sounds it sweeps over are pushed aside.
      ix.current = {
        kind: 'pen', id, sides, start: local(e), moved: false, dx: 0, dy: 0,
        moving: [id], carried: new Set(), tree: t, startPens: s.pens, startDots: s.dots,
        limit: innerLimit(id, t, s.pens, s.dots),
      }
      beginDrift(t.dotPen, new Set())
      return
    }
    ix.current = {
      kind: 'pen', id, start: local(e), moved: false, dx: 0, dy: 0,
      moving: Object.keys(s.pens).filter(isDesc), // the group and its sub-groups
      carried: new Set(t.members[id]),
      tree: t, startPens: s.pens, startDots: s.dots, // to settle against, or to restore
      at: { dx: 0, dy: 0 },
    }
    beginDrift(t.dotPen, ix.current.carried)
  }

  // Which sides of rectangle r the screen point p is on: {x: 'x0'|'x1'|null,
  // y: 'y0'|'y1'|null}, or null if neither.
  function sidesAt(r, p) {
    const [wx, wy] = toWorld(view, p)
    const tol = EDGE_GRAB / view.k
    const pick = (v, a, b) => {
      const da = Math.abs(v - a), db = Math.abs(v - b)
      return Math.min(da, db) > tol ? null : da <= db ? 0 : 1
    }
    const sx = pick(wx, r.x0, r.x1), sy = pick(wy, r.y0, r.y1)
    if (sx === null && sy === null) return null
    // The top-left corner holds the grip, so it does not resize: take the
    // nearer of its two sides.
    if (sx === 0 && sy === 0) {
      if (Math.abs(wx - r.x0) < Math.abs(wy - r.y0)) return { x: 'x0', y: null }
      return { x: null, y: 'y0' }
    }
    return { x: sx === null ? null : sx ? 'x1' : 'x0', y: sy === null ? null : sy ? 'y1' : 'y0' }
  }
  const sideCursor = (sd) => (!sd ? '' : sd.x && sd.y ? ((sd.x === 'x0') === (sd.y === 'y0') ? 'nwse-resize' : 'nesw-resize') : sd.x ? 'ew-resize' : 'ns-resize')

  // The box a resized group must keep holding so that nothing inside it is
  // displaced: its sub-groups and its own sounds, with room.
  function innerLimit(id, t, pens, dots) {
    const kids = Object.keys(pens).filter((q) => t.parent[q] === id)
    const m = (MARGIN * 1.01) / view.k
    const pts = [
      ...kids.flatMap((q) => corners(grow(pens[q], (PAD * 0.75) / view.k))),
      ...t.direct[id].flatMap((d) => [[dots[d].x - m, dots[d].y - m], [dots[d].x + m, dots[d].y + m]]),
    ]
    if (!pts.length) return null
    const b = bbox(pts), r = pens[id] // never past where the outline already is
    return { x0: Math.max(b.x0, r.x0), y0: Math.max(b.y0, r.y0), x1: Math.min(b.x1, r.x1), y1: Math.min(b.y1, r.y1) }
  }

  // Resize the group by moving its grabbed sides to (dx, dy) from where they
  // started, in small steps, pushing sounds out of its way as it grows. Groups
  // beside it that it runs into are taken in, and it grows round them. It
  // stops shrinking where it would displace anything inside.
  function resizePen(I, dx, dy) {
    const k = view.k, G = drift.current, r0 = I.startPens[I.id], min = MIN_PEN / k, L = I.limit
    const rectAt = (fx, fy) => {
      const r = { ...r0 }
      if (I.sides.x === 'x0') r.x0 = Math.min(r0.x0 + fx, r0.x1 - min, L ? L.x0 : Infinity)
      if (I.sides.x === 'x1') r.x1 = Math.max(r0.x1 + fx, r0.x0 + min, L ? L.x1 : -Infinity)
      if (I.sides.y === 'y0') r.y0 = Math.min(r0.y0 + fy, r0.y1 - min, L ? L.y0 : Infinity)
      if (I.sides.y === 'y1') r.y1 = Math.max(r0.y1 + fy, r0.y0 + min, L ? L.y1 : -Infinity)
      return r
    }
    const at = I.at ?? { dx: 0, dy: 0 }
    const n = Math.max(1, Math.ceil((Math.hypot(dx - at.dx, dy - at.dy) * k) / STEP))
    let pens = G.pens, dots = G.dots
    for (let i = 1; i <= n; i++) {
      const e = engulf(rectAt(at.dx + ((dx - at.dx) * i) / n, at.dy + ((dy - at.dy) * i) / n),
        I.tree.parent[I.id] ?? null, I.tree.parent, I.startPens, PAD / k, I.id)
      I.taken = e.taken
      pens = { ...I.startPens, [I.id]: e.rect }
      dots = settle(dots, pens, I.tree.dotPen, { margin: MARGIN / k, sep: SEP / k, active: [pens[I.id]] }).dots
    }
    I.at = { dx, dy }
    G.pens = pens
    G.dots = dots
    G.active = [pens[I.id]]
    update(() => ({ pens, dots }))
  }

  // Move the dragged group to (dx, dy) in small steps; at each step it pushes
  // the sounds it runs into out of its way, keeping them in their own group.
  function dragPen(I, dx, dy) {
    const margin = MARGIN / view.k
    const n = Math.max(1, Math.ceil((Math.hypot(dx - I.at.dx, dy - I.at.dy) * view.k) / STEP))
    const G = drift.current
    let pens = G.pens, dots = G.dots
    for (let i = 1; i <= n; i++) {
      const sx = I.at.dx + ((dx - I.at.dx) * i) / n, sy = I.at.dy + ((dy - I.at.dy) * i) / n
      pens = { ...I.startPens }
      for (const q of I.moving) pens[q] = moveRect(I.startPens[q], sx, sy)
      dots = { ...dots }
      for (const d of I.carried) dots[d] = { x: I.startDots[d].x + sx, y: I.startDots[d].y + sy }
      dots = settle(dots, pens, I.tree.dotPen, { margin, sep: SEP / view.k, active: [pens[I.id]], fixed: I.carried }).dots
    }
    I.at = { dx, dy }
    G.pens = pens
    G.dots = dots
    G.active = [pens[I.id]]
    update(() => ({ pens, dots }))
  }

  // Place a dropped, drawn or resized group with layout.place (a dropped one
  // joins a group it lands on, which grows; a drawn or resized one goes into
  // `join` and takes in `taken`; groups in the way are pushed aside). Sounds
  // that moved with a pushed group keep heading for their spots within it.
  function placePen(I, id, pens, moving, carried, ptr, join, taken) {
    const G = drift.current
    const k = view.k
    const res = place({
      id, pens, moving, carried, tree: I.tree, dots: G.dots, ptr, join, taken,
      pad: PAD / k, gap: GAP / k, margin: MARGIN / k, sep: SEP / k,
    })
    if (res.problem) return res
    for (const [d, a] of Object.entries(G.anchors)) {
      const sh = a && !carried.has(d) && I.tree.dotPen[d] && res.shift[I.tree.dotPen[d]]
      if (sh && (sh.dx || sh.dy)) G.anchors[d] = { x: a.x + sh.dx, y: a.y + sh.dy }
    }
    G.dots = res.dots
    endDrift(res.pens, [id, ...res.changed].map((q) => res.pens[q]))
    return res
  }

  function dropPen(I) {
    const res = I.sides
      ? placePen(I, I.id, drift.current.pens, I.moving, I.carried, I.ptr, I.tree.parent[I.id] ?? null, I.taken ?? [])
      : placePen(I, I.id, drift.current.pens, I.moving, I.carried, I.ptr)
    if (res.problem) {
      revertPen(I)
      say(res.problem)
      return
    }
    const { pens, dots } = res
    update(() => ({ pens, dots }))
    const pushed = Object.keys(dots).filter((d) => !I.carried.has(d) &&
      (dots[d].x !== I.startDots[d].x || dots[d].y !== I.startDots[d].y))
    if (I.sides ? I.taken?.length : res.target && res.target !== (I.tree.parent[I.id] ?? null)) did('nest')
    if (I.sides) {
      did('resize')
      const { x0, y0, x1, y1 } = I.startPens[I.id], to = pens[I.id]
      log('resize-group', { group: I.id, from: { x0, y0, x1, y1 }, to: { x0: to.x0, y0: to.y0, x1: to.x1, y1: to.y1 }, taken: I.taken ?? [], changed: res.changed, pushed })
    } else log('move-group', { group: I.id, dx: I.dx, dy: I.dy, parent: res.target, changed: res.changed, pushed })
  }

  // Put the dragged group back where it was; sounds it pushed wander back.
  function revertPen(I) {
    const G = drift.current
    G.dots = { ...G.dots }
    for (const d of I.carried) G.dots[d] = I.startDots[d]
    endDrift(I.startPens, [])
    const dots = G.dots
    update(() => ({ pens: I.startPens, dots }))
  }

  const onMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    const I = ix.current
    if (!I) return

    if (I.kind === 'pinch') {
      if (pointers.current.size < 2) return
      const [a, b] = [...pointers.current.values()]
      const k = clampK((I.v.k * Math.hypot(a.x - b.x, a.y - b.y)) / I.dist)
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const [wx, wy] = toWorld(I.v, I.mid)
      update(() => ({ view: { k, x: mid.x - wx * k, y: mid.y - wy * k } }))
      if (Math.abs(k / I.v.k - 1) > 0.05) did('zoom')
      return
    }
    if (I.kind === 'pan') {
      update(() => ({ view: { ...I.v, x: I.v.x + p.x - I.start.x, y: I.v.y + p.y - I.start.y } }))
      return
    }
    if (I.kind === 'draw') {
      drawTo(I, toWorld(view, p))
      return
    }
    if (!I.moved && Math.hypot(p.x - I.start.x, p.y - I.start.y) < CLICK_SLOP) return
    I.moved = true
    I.dx = (p.x - I.start.x) / view.k
    I.dy = (p.y - I.start.y) / view.k
    if (I.kind === 'dot') {
      update((s) => ({ dots: { ...s.dots, [I.id]: { x: I.orig.x + I.dx, y: I.orig.y + I.dy } } }))
    } else if (I.kind === 'pen') {
      I.ptr = { x: toWorld(view, p)[0], y: toWorld(view, p)[1] }
      I.sides ? resizePen(I, I.dx, I.dy) : dragPen(I, I.dx, I.dy)
    }
  }

  const onUp = (e) => {
    if (!pointers.current.delete(e.pointerId)) return
    const I = ix.current
    if (!I) return
    if (I.kind === 'pinch') {
      if (pointers.current.size === 0) ix.current = null
      return
    }
    if (e.type !== 'pointerup') return abort() // cancelled, or capture lost
    ix.current = null

    if (I.kind === 'dot') {
      if (!I.moved) { play(I.id); did('play') } else {
        const to = { x: I.orig.x + I.dx, y: I.orig.y + I.dy }
        log('move-sound', { sound: I.id, from: I.orig, to })
        const pens = stateRef.current.pens
        const home = homeOf(to.x, to.y, pens)
        if (home && home !== homeOf(I.orig.x, I.orig.y, pens)) did('group')
      }
    } else if (I.kind === 'pen') {
      I.moved ? dropPen(I) : endDrift(I.startPens, [])
    } else if (I.kind === 'draw') {
      setDraft(null)
      finishDraw(I)
    }
  }

  // A new group holds no sounds of its own: sounds under it have been pushed
  // out as it was drawn. It goes into the group it was started in and takes in
  // the groups there that it runs into. If it is refused, the sounds wander
  // back.
  function finishDraw(I) {
    const drawn = rectOf(...I.start, ...I.end)
    const refuse = (msg) => { endDrift(I.startPens, []); if (msg) say(msg) }
    if ((drawn.x1 - drawn.x0) * view.k < MIN_PEN || (drawn.y1 - drawn.y0) * view.k < MIN_PEN) return refuse()
    const { rect: r, taken } = drawnRect(I, I.end)
    const s = stateRef.current
    const id = 'g' + Math.random().toString(36).slice(2, 8)
    const hue = Math.round((s.hueBase + s.penCount * 137.508) % 360)
    const res = placePen(I, id, { ...I.startPens, [id]: { ...r, hue } }, [id], new Set(), { x: I.end[0], y: I.end[1] }, I.parent, taken)
    if (res.problem) return refuse(res.problem)
    const { pens, dots } = res
    update(() => ({ pens, dots, penCount: s.penCount + 1 }))
    const pushed = Object.keys(dots).filter((d) => dots[d].x !== s.dots[d].x || dots[d].y !== s.dots[d].y)
    log('create-group', { group: id, rect: pens[id], parent: res.target, taken, changed: res.changed, pushed })
    did('draw')
    if (taken.length) did('nest')
  }

  function deletePen(id) {
    update((s) => {
      const { [id]: _, ...pens } = s.pens
      return { pens }
    })
    log('delete-group', { group: id })
  }

  // The rectangle pen `id` would have if shrunk round its own sounds and
  // sub-groups, with room for dots and labels; null if it holds nothing. It
  // never grows past the current outline, so nothing new can fall inside.
  function fitted(id) {
    const s = stateRef.current
    const t = computeTree(s.dots, s.pens)
    const kids = Object.keys(s.pens).filter((q) => t.parent[q] === id)
    const dots = t.direct[id]
    if (!dots.length && !kids.length) return null
    const p = PAD / k, label = dots.some((d) => names[d]) ? 14 / k : 0
    const parts = [
      ...kids.map((q) => grow(s.pens[q], p)),
      ...dots.map((d) => ({ x0: s.dots[d].x - p, y0: s.dots[d].y - p, x1: s.dots[d].x + p, y1: s.dots[d].y + p + label })),
    ]
    const b = bbox(parts.flatMap(corners))
    const r = s.pens[id]
    return { x0: Math.max(r.x0, b.x0), y0: Math.max(r.y0, b.y0), x1: Math.min(r.x1, b.x1), y1: Math.min(r.y1, b.y1) }
  }

  function shrinkPen(id) {
    const r = fitted(id)
    const from = stateRef.current.pens[id]
    if (!r || ['x0', 'y0', 'x1', 'y1'].every((c) => Math.abs(r[c] - from[c]) < 1e-6)) return
    update((s) => ({ pens: { ...s.pens, [id]: { ...s.pens[id], ...r } } }))
    log('shrink-group', { group: id, from: { x0: from.x0, y0: from.y0, x1: from.x1, y1: from.y1 }, to: r })
  }

  const soundIds = useMemo(() => sounds.map((s) => s.id), [sounds])
  const done = state.hints ?? []
  const hint = HINTS.find(([key]) => !done.includes(key) && (key !== 'nest' || Object.keys(state.pens).length >= 2))?.[1]
  const issues = useMemo(() => sortIssues(tree, soundIds, state.played), [tree, soundIds, state.played])
  const pensBySize = useMemo(
    () => Object.keys(state.pens).sort((a, b) => rectArea(state.pens[b]) - rectArea(state.pens[a])),
    [state.pens],
  )
  const names = useMemo(() => Object.fromEntries(sounds.map((s) => [s.id, s.name])), [sounds])
  const played = new Set(state.played)
  const k = view.k
  // Sounds have a fixed size on screen, so when zoomed out they shrink to
  // stay clear of the outlines around them (labels go first).
  // Corners are rounded, but less so where a sound sits close to one, so it
  // is never drawn outside the curve.
  const penRadius = useMemo(() => Object.fromEntries(Object.entries(state.pens).map(([id, r]) => [id,
    Math.min(CORNER / k, ...soundIds.map((d) => cornerFit(state.dots[d].x, state.dots[d].y, r, (DOT_ROOM * DOT_MIN) / k)))])),
  [soundIds, state.dots, state.pens, k])
  const dotSize = useMemo(() => Object.fromEntries(soundIds.map((id) => {
    const { x, y } = state.dots[id]
    const room = Math.min(Infinity, ...Object.entries(state.pens).map(([q, r]) => roundedEdgeDist(x, y, r, penRadius[q]))) * k
    const s = Math.max(DOT_MIN, Math.min(1, room / DOT_ROOM))
    // Drawn this size, the dot (outline included, and the group's own
    // outline) may still overhang; draw it moved in just far enough.
    const rd = ((9 + 1.5) * s + 1) / k
    const inside = [], outside = []
    for (const [q, r] of Object.entries(state.pens)) (inRect(x, y, r) ? inside : outside).push({ r, rad: penRadius[q] })
    const at = room * k < (9 + 1.5) * s + 1 ? clearOf(x, y, rd, inside, outside) : { x, y }
    return [id, { s, label: room >= LABEL_ROOM, ...at }]
  })), [soundIds, state.dots, state.pens, penRadius, k])

  // A pen's grip or button gives way to any sound under its tap area (the
  // grip stays while its pen is being dragged by it).
  const clear = (x, y) => soundIds.every((d) => {
    const z = dotSize[d]
    return Math.hypot(z.x - x, z.y - y) * k >= HIT + 7 * z.s
  })
  const dragging = ix.current?.kind === 'pen' && !ix.current.sides ? ix.current.id : null

  return (
    <div class="sort">
      <svg
        ref={svgRef}
        class={`canvas ${ix.current?.kind === 'pan' ? 'panning' : ''}`}
        onPointerDown={onBgDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onLostPointerCapture={onUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        <g transform={`translate(${view.x},${view.y}) scale(${k})`}>
          {pensBySize.map((id) => {
            const p = state.pens[id]
            const box = { x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0, rx: penRadius[id] }
            const empty = !tree.live(id)
            return (
              <g key={id} class={`pen`}>
                <rect {...box} fill={penFill(p.hue)} stroke={penStroke(p.hue)} stroke-width={2 / k}
                  stroke-dasharray={empty ? `${6 / k} ${4 / k}` : undefined} class="pen-body" />
                <rect {...box} class="pen-edge" stroke-width={(2 * EDGE_GRAB) / k} onPointerDown={onPenDown(id)}
                  onPointerMove={(e) => { e.currentTarget.style.cursor = sideCursor(sidesAt(p, local(e))) }}>
                  <title>Drag to resize this pen</title>
                </rect>
              </g>
            )
          })}
          {draft && (
            <rect class="lasso" x={draft.x0} y={draft.y0} width={draft.x1 - draft.x0} height={draft.y1 - draft.y0}
              rx={8 / k} stroke-width={2 / k} stroke-dasharray={`${5 / k} ${4 / k}`} />
          )}
          {soundIds.map((id) => {
            const sz = dotSize[id]
            const { x, y } = sz
            return (
              <g key={id} transform={`translate(${x},${y}) scale(${sz.s / k})`}
                class={`dot ${played.has(id) ? 'played' : ''} ${playing === id ? 'playing' : ''}`}
                onPointerDown={onDotDown(id)}>
                <circle r={14} class="hit" />
                <circle r={playing === id ? 9 : 7} class="mark" />
                {names[id] && sz.label && <text y={22}>{names[id]}</text>}
              </g>
            )
          })}
          {pensBySize.map((id) => {
            const p = state.pens[id]
            const w = (p.x1 - p.x0) * k // buttons that would stick out past the outline are hidden
            return (
              <g key={id} class="tab" transform={`translate(${p.x0},${p.y0}) scale(${1 / k})`}>
                {(dragging === id || clear(p.x0, p.y0)) && <g onPointerDown={onPenDown(id)} class="grip">
                  <circle r={HIT} class="hit" />
                  <circle r={GRIP_R} fill={penStroke(p.hue)} />
                  <path d="M-6,-4h12M-6,0h12M-6,4h12" transform={`scale(${GRIP_R / 12})`} stroke="white" stroke-width={1.5} />
                  <title>Drag to move this pen</title>
                </g>}
                {w >= TAB_ROOM.del && clear(p.x0 + TAB_X.del / k, p.y0) && <g class="del" transform={`translate(${TAB_X.del},0)`} onPointerDown={(e) => { e.stopPropagation(); deletePen(id) }}>
                  <circle r={HIT} class="hit" />
                  <circle r={BTN_R} fill="white" stroke={penStroke(p.hue)} stroke-width={1.5} />
                  <path d="M-4,-4l8,8M4,-4l-8,8" transform={`scale(${BTN_R / 10})`} stroke={penStroke(p.hue)} stroke-width={1.8} />
                  <title>Remove this pen (the sounds stay where they are)</title>
                </g>}
                {w >= TAB_ROOM.shrink && clear(p.x0 + TAB_X.shrink / k, p.y0) && (tree.direct[id]?.length > 0 || Object.keys(state.pens).some((q) => tree.parent[q] === id)) && (
                  <g class="shrink" transform={`translate(${TAB_X.shrink},0)`} onPointerDown={(e) => { e.stopPropagation(); shrinkPen(id) }}>
                    <circle r={HIT} class="hit" />
                    <circle r={BTN_R} fill="white" stroke={penStroke(p.hue)} stroke-width={1.5} />
                    <path transform={`scale(${BTN_R / 10})`} d="M-6,-6l4,4m0,-3v3h-3M6,-6l-4,4m0,-3v3h3M-6,6l4,-4m0,3v-3h-3M6,6l-4,-4m0,3v-3h3"
                      fill="none" stroke={penStroke(p.hue)} stroke-width={1.4} stroke-linecap="round" stroke-linejoin="round" />
                    <title>Shrink this pen to fit what it holds</title>
                  </g>
                )}
              </g>
            )
          })}
        </g>
      </svg>

      {hint && <div class="help" key={hint}>{hint}</div>}
      {flash && <div class="flash" key={flash.t}>{flash.text}</div>}

      <button class="fab fit" onClick={fit} title="Show all" aria-label="Show all">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        </svg>
      </button>
      <button class={`primary continue ${issues.length ? '' : 'ready'}`} disabled={issues.length > 0} onClick={onContinue}>
        Continue to describing →
      </button>
    </div>
  )
}

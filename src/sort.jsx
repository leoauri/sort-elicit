import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { bbox, chaikin, polyArea, polyPath, relation, simplifyClosed, translate } from './geometry.js'
import { sortIssues } from './model.js'
import { penFill, penStroke } from './colors.js'

const CLICK_SLOP = 4 // px of movement before a press counts as a drag
const clampK = (k) => Math.min(40, Math.max(0.05, k))

function zoomAt(v, sx, sy, f) {
  const k = clampK(v.k * f)
  return { k, x: sx - ((sx - v.x) * k) / v.k, y: sy - ((sy - v.y) * k) / v.k }
}

export function SortStage({ state, update, tree, sounds, play, playing, log, onContinue }) {
  const svgRef = useRef()
  const ix = useRef(null) // the gesture in progress
  const pointers = useRef(new Map())
  const space = useRef(false)
  const [lasso, setLasso] = useState(null)
  const [flash, setFlash] = useState(null)
  const [hl, setHl] = useState(null)
  const stateRef = useRef(state)
  stateRef.current = state
  const view = state.view ?? { x: 0, y: 0, k: 1 }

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
    const pts = [...Object.values(s.dots).map((d) => [d.x, d.y]), ...Object.values(s.pens).flatMap((p) => p.points)]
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
      if (e.ctrlKey || e.metaKey) setView((v) => zoomAt(v, p.x, p.y, Math.exp(-e.deltaY * 0.01)))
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
    }
    const onKey = (e) => {
      if (e.target.closest?.('input, textarea')) return
      if (e.code === 'Space') { space.current = e.type === 'keydown'; e.preventDefault() }
      if (e.code === 'Escape' && ix.current?.kind === 'lasso') { ix.current = null; setLasso(null) }
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    svg.addEventListener('gesturestart', onGStart)
    svg.addEventListener('gesturechange', onGChange)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      svg.removeEventListener('wheel', onWheel)
      svg.removeEventListener('gesturestart', onGStart)
      svg.removeEventListener('gesturechange', onGChange)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [])

  function capture(e) {
    svgRef.current.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, local(e))
  }

  function startPinch() {
    const [a, b] = [...pointers.current.values()]
    ix.current = {
      kind: 'pinch',
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      v: view,
    }
    setLasso(null)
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
    ix.current = { kind: 'lasso', points: [toWorld(view, p)] }
    setLasso(ix.current.points)
  }

  const onDotDown = (id) => (e) => {
    e.stopPropagation()
    if (e.button !== 0) return
    capture(e)
    if (pointers.current.size > 1) return startPinch()
    ix.current = { kind: 'dot', id, start: local(e), orig: { ...state.dots[id] }, moved: false, dx: 0, dy: 0 }
  }

  const onPenDown = (id) => (e) => {
    e.stopPropagation()
    if (e.button !== 0) return
    capture(e)
    if (pointers.current.size > 1) return startPinch()
    const isDesc = (q) => { for (let p = q; p; p = tree.parent[p]) if (p === id) return true; return false }
    const pens = Object.fromEntries(Object.keys(state.pens).filter(isDesc).map((q) => [q, state.pens[q].points]))
    const dots = Object.fromEntries(tree.members[id].map((d) => [d, state.dots[d]]))
    ix.current = { kind: 'pen', id, start: local(e), pens, dots, moved: false, dx: 0, dy: 0 }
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
      return
    }
    if (I.kind === 'pan') {
      update(() => ({ view: { ...I.v, x: I.v.x + p.x - I.start.x, y: I.v.y + p.y - I.start.y } }))
      return
    }
    if (I.kind === 'lasso') {
      const w = toWorld(view, p)
      const last = I.points[I.points.length - 1]
      if (Math.hypot(w[0] - last[0], w[1] - last[1]) * view.k > 3) {
        I.points.push(w)
        setLasso([...I.points])
      }
      return
    }
    if (!I.moved && Math.hypot(p.x - I.start.x, p.y - I.start.y) < CLICK_SLOP) return
    I.moved = true
    I.dx = (p.x - I.start.x) / view.k
    I.dy = (p.y - I.start.y) / view.k
    if (I.kind === 'dot') {
      update((s) => ({ dots: { ...s.dots, [I.id]: { x: I.orig.x + I.dx, y: I.orig.y + I.dy } } }))
    } else if (I.kind === 'pen') {
      update((s) => {
        const pens = { ...s.pens }
        for (const [q, pts] of Object.entries(I.pens)) pens[q] = { ...pens[q], points: translate(pts, I.dx, I.dy) }
        const dots = { ...s.dots }
        for (const [d, o] of Object.entries(I.dots)) dots[d] = { x: o.x + I.dx, y: o.y + I.dy }
        return { pens, dots }
      })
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
    ix.current = null
    if (e.type === 'pointercancel') {
      setLasso(null)
      return
    }

    if (I.kind === 'dot') {
      if (!I.moved) play(I.id)
      else log('move-sound', { sound: I.id, from: I.orig, to: { x: I.orig.x + I.dx, y: I.orig.y + I.dy } })
    } else if (I.kind === 'pen' && I.moved) {
      const others = Object.entries(stateRef.current.pens).filter(([q]) => !(q in I.pens))
      const clash = Object.values(I.pens).some((pts) =>
        others.some(([, o]) => relation(translate(pts, I.dx, I.dy), o.points) === 'overlap'),
      )
      if (clash) {
        update((s) => {
          const pens = { ...s.pens }
          for (const [q, pts] of Object.entries(I.pens)) pens[q] = { ...pens[q], points: pts }
          return { pens, dots: { ...s.dots, ...I.dots } }
        })
        say('Groups can’t partly overlap: drop it fully inside or fully outside another group')
      } else log('move-group', { group: I.id, dx: I.dx, dy: I.dy })
    } else if (I.kind === 'lasso') {
      setLasso(null)
      finishLasso(I.points)
    }
  }

  function finishLasso(points) {
    const b = bbox(points)
    if ((b.x1 - b.x0) * view.k < 24 || (b.y1 - b.y0) * view.k < 24) return
    const poly = chaikin(simplifyClosed(points, 1.5 / view.k))
    if (poly.length < 6 || polyArea(poly) * view.k * view.k < 400) return
    const s = stateRef.current
    if (Object.values(s.pens).some((p) => relation(poly, p.points) === 'overlap')) {
      say('Outlines can’t cross: draw a group fully inside or fully outside other groups')
      return
    }
    const id = 'g' + Math.random().toString(36).slice(2, 8)
    const hue = Math.round((s.hueBase + s.penCount * 137.508) % 360)
    update((s) => ({ pens: { ...s.pens, [id]: { points: poly, hue } }, penCount: s.penCount + 1 }))
    log('create-group', { group: id, points: poly.length })
  }

  function deletePen(id) {
    update((s) => {
      const { [id]: _, ...pens } = s.pens
      return { pens }
    })
    log('delete-group', { group: id })
  }

  const soundIds = useMemo(() => sounds.map((s) => s.id), [sounds])
  const issues = useMemo(() => sortIssues(tree, soundIds, state.played), [tree, soundIds, state.played])
  const pensBySize = useMemo(
    () => Object.keys(state.pens).sort((a, b) => polyArea(state.pens[b].points) - polyArea(state.pens[a].points)),
    [state.pens],
  )
  const names = useMemo(() => Object.fromEntries(sounds.map((s) => [s.id, s.name])), [sounds])
  const hlDots = new Set(hl?.dots ?? [])
  const hlPens = new Set(hl?.pens ?? [])
  const played = new Set(state.played)
  const k = view.k

  return (
    <div class="sort">
      <svg
        ref={svgRef}
        class={`canvas ${ix.current?.kind === 'pan' ? 'panning' : ''}`}
        onPointerDown={onBgDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        <g transform={`translate(${view.x},${view.y}) scale(${k})`}>
          {pensBySize.map((id) => {
            const p = state.pens[id]
            const d = polyPath(p.points)
            const empty = !tree.live(id)
            return (
              <g key={id} class={`pen ${hlPens.has(id) ? 'hl' : ''}`}>
                <path d={d} fill={penFill(p.hue)} stroke={penStroke(p.hue)} stroke-width={2 / k}
                  stroke-dasharray={empty ? `${6 / k} ${4 / k}` : undefined} class="pen-body" />
                <path d={d} class="pen-edge" stroke-width={14 / k} onPointerDown={onPenDown(id)} />
              </g>
            )
          })}
          {lasso && lasso.length > 1 && (
            <path class="lasso" d={'M' + lasso.map(([x, y]) => `${x},${y}`).join('L')} stroke-width={2 / k}
              stroke-dasharray={`${5 / k} ${4 / k}`} />
          )}
          {soundIds.map((id) => {
            const { x, y } = state.dots[id]
            return (
              <g key={id} transform={`translate(${x},${y}) scale(${1 / k})`}
                class={`dot ${played.has(id) ? 'played' : ''} ${playing === id ? 'playing' : ''} ${hlDots.has(id) ? 'hl' : ''}`}
                onPointerDown={onDotDown(id)}>
                <circle r={14} class="hit" />
                <circle r={playing === id ? 9 : 7} class="mark" />
                {names[id] && <text y={22}>{names[id]}</text>}
              </g>
            )
          })}
          {pensBySize.map((id) => {
            const p = state.pens[id]
            const top = p.points.reduce((a, b) => (b[1] < a[1] ? b : a))
            return (
              <g key={id} class="tab" transform={`translate(${top[0]},${top[1]}) scale(${1 / k})`}>
                <g onPointerDown={onPenDown(id)} class="grip">
                  <rect x={-26} y={-11} width={34} height={22} rx={11} fill={penStroke(p.hue)} />
                  <path d="M-17,-4h12M-17,0h12M-17,4h12" stroke="white" stroke-width={1.5} />
                  <title>Drag to move this group</title>
                </g>
                <g class="del" onPointerDown={(e) => { e.stopPropagation(); deletePen(id) }}>
                  <circle cx={14} r={10} fill="white" stroke={penStroke(p.hue)} stroke-width={1.5} />
                  <path d="M10,-4l8,8M18,-4l-8,8" stroke={penStroke(p.hue)} stroke-width={1.8} />
                  <title>Remove this outline (the sounds stay where they are)</title>
                </g>
              </g>
            )
          })}
        </g>
      </svg>

      <div class="help">
        <b>Click</b> a sound to hear it · <b>drag</b> sounds to move them · <b>draw a loop</b> on empty space to make a group
        (draw inside a group for a sub-group) · <b>drag a group</b> by its tab or outline · <b>pinch / scroll</b> to zoom and pan
        (or hold space and drag)
      </div>
      {flash && <div class="flash" key={flash.t}>{flash.text}</div>}

      <footer>
        <div class="tools">
          <button onClick={fit}>Show all</button>
          <button onClick={() => { const r = svgRef.current.getBoundingClientRect(); setView((v) => zoomAt(v, r.width / 2, r.height / 2, 1 / 1.4)) }}>−</button>
          <button onClick={() => { const r = svgRef.current.getBoundingClientRect(); setView((v) => zoomAt(v, r.width / 2, r.height / 2, 1.4)) }}>+</button>
        </div>
        <ul class="issues">
          {issues.map((i) => (
            <li key={i.text} onMouseEnter={() => setHl(i)} onMouseLeave={() => setHl(null)}>{i.text}</li>
          ))}
          {!issues.length && <li class="ok">All sounds are grouped.</li>}
        </ul>
        <button class="primary" disabled={issues.length > 0} onClick={onContinue}>
          Continue to describing →
        </button>
      </footer>
    </div>
  )
}

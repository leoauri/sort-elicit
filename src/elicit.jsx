import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { bbox, corners, rectArea } from './geometry.js'
import { penFill, penSolid, penStroke } from './colors.js'

export function ElicitStage({ state, update, tree, play, playAll, stop, playing, log, pause, onBack, onFinish }) {
  const total = state.pairs.length
  const open = state.queue.length
  const key = state.queue[0]

  if (!key) {
    return (
      <div class="elicit">
        <div class="message">
          <h2>All {total} pairs are described</h2>
          <p>You can still go back and change your groups. Pairs affected by a change will come back for review.</p>
          <div class="row">
            <button onClick={pause} title="Pause the session">Pause</button>
            <button onClick={onBack}>← Back to grouping</button>
            <button class="primary" onClick={onFinish}>Finish</button>
          </div>
        </div>
      </div>
    )
  }

  // Moving on to another pair (skip or save) silences the current one.
  const skip = () => {
    if (open === 1) return
    stop()
    update((s) => {
      const queue = [...s.queue.slice(1), s.queue[0]]
      return { queue, current: queue[0] }
    })
    log('skip', { pair: key })
  }

  const save = (sides) => {
    stop()
    update((s) => {
      const old = s.answers[key]
      const entry = {
        sides,
        at: Date.now(),
        history: old ? [...(old.history ?? []), { ...old, history: undefined }] : [],
      }
      const queue = s.queue.filter((k) => k !== key)
      const { [key]: _, ...drafts } = s.drafts ?? {}
      return { answers: { ...s.answers, [key]: entry }, queue, current: queue[0] ?? null, drafts }
    })
    log('describe', { pair: key, review: !!state.answers[key], sides: sides.map(({ pen, text }) => ({ pen, text })) })
  }

  // Unsaved text is kept in the session state, so it survives going back to
  // grouping, skipping, and reloading.
  const setDraft = (draft) => update((s) => ({ drafts: { ...s.drafts, [key]: draft } }))

  return (
    <div class="elicit">
      <div class="progress">
        <div class="bar"><div style={{ width: `${(100 * (total - open)) / total}%` }} /></div>
        <span>{total - open} of {total} pairs described</span>
        <button onClick={pause} title="Pause the session">Pause</button>
        <button onClick={onBack}>← Back to grouping</button>
      </div>
      <Pair key={key} pairKey={key} {...{ state, tree, play, playAll, playing, save, skip, setDraft, canSkip: open > 1 }} />
    </div>
  )
}

// Play buttons don't take focus, so typing continues in the box that had it.
const keepFocus = (e) => e.preventDefault()

function Pair({ pairKey, state, tree, play, playAll, playing, save, skip, setDraft, canSkip }) {
  const [a, b] = pairKey.split('|')
  const [L, R] = state.pairMeta[pairKey].flip ? [b, a] : [a, b]
  const G = tree.groups
  const prev = state.answers[pairKey]
  const prevText = (p) => prev?.sides.find((s) => s.pen === p)?.text ?? ''
  const draft = state.drafts?.[pairKey]
  const [texts, setTextsLocal] = useState({ [L]: draft?.texts[L] ?? prevText(L), [R]: draft?.texts[R] ?? prevText(R) })
  const setTexts = (t) => { setTextsLocal(t); setDraft({ texts: t }) }
  // Tab always moves between the two boxes. A new pair starts in the first box,
  // or in the second if the first already has text.
  const boxes = [useRef(null), useRef(null)]
  useEffect(() => {
    // Not on touch screens: the keyboard would cover the sounds before they are heard.
    if (matchMedia('(pointer: coarse)').matches) return
    const i = [L, R].findIndex((p) => !texts[p].trim())
    if (i >= 0) boxes[i].current?.focus()
  }, [])
  const changed = (p) => {
    const old = prev?.sides.find((s) => s.pen === p)
    return old && old.members.join() !== G[p].members.join()
  }
  const ready = texts[L].trim() && texts[R].trim()
  const context = G[L].rest || G[R].rest
    ? 'A sub-group compared with the other sounds in its group (those not in any sub-group).'
    : G[L].parent
      ? 'Two sub-groups inside the same larger group.'
      : 'Two of your top-level groups.'

  const submit = () =>
    ready && save([L, R].map((p) => ({ pen: p, members: G[p].members, text: texts[p].trim() })))

  return (
    <div class="pair">
      {prev && (
        <p class="review">
          You described these groups before, but since then you changed {changed(L) && changed(R) ? 'both groups' : 'one of them'}.
          Check that your descriptions still fit, edit them if needed, then confirm.
        </p>
      )}
      <div class="context">
        <MiniMap state={state} tree={tree} focus={[L, R]} />
        <p>{context}</p>
      </div>
      <div class="sides">
        {[L, R].map((p, i) => (
          <section key={p} class={G[p].rest ? 'rest' : ''}
            style={{ '--c': penStroke(state.pens[G[p].pen].hue), '--bg': penSolid(state.pens[G[p].pen].hue) }}>
            <header>
              <span class="swatch" />
              <span class="count">{G[p].members.length} sound{G[p].members.length > 1 ? 's' : ''}</span>
              {changed(p) && <span class="badge">changed</span>}
              <button onMouseDown={keepFocus} onClick={() => playAll(G[p].members, p)}>▶ Play all</button>
            </header>
            <div class="members">
              {G[p].members.map((id, n) => (
                <button key={id} class={playing === id ? 'playing' : ''} onMouseDown={keepFocus} onClick={() => play(id)} title="Play">
                  {n + 1}
                </button>
              ))}
            </div>
            <label>
              This group is more…
              <textarea
                ref={boxes[i]}
                rows={4}
                value={texts[p]}
                placeholder="one or more words"
                onInput={(e) => setTexts({ ...texts, [p]: e.currentTarget.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
                  if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault()
                    boxes[1 - i].current?.focus()
                  }
                }}
              />
            </label>
          </section>
        ))}
      </div>
      <div class="actions">
        <span class="spacer skip-note">{canSkip ? 'Skipped pairs come back later.' : ''}</span>
        <button onClick={skip} disabled={!canSkip} title={canSkip ? 'This pair will come back later' : 'This is the last pair left'}>
          Skip for now
        </button>
        <button class="primary" disabled={!ready} onClick={submit}>
          {prev ? 'Confirm' : 'Save'} &amp; next →
        </button>
      </div>
    </div>
  )
}

function MiniMap({ state, tree, focus }) {
  const pens = useMemo(
    () => Object.keys(state.pens).filter(tree.live).sort((a, b) => rectArea(state.pens[b]) - rectArea(state.pens[a])),
    [state.pens, tree],
  )
  const b = bbox([...Object.values(state.dots).map((d) => [d.x, d.y]), ...pens.flatMap((p) => corners(state.pens[p]))])
  const pad = Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.04 + 10
  const s = Math.max(b.x1 - b.x0, b.y1 - b.y0) / 300
  const inFocus = new Set(focus.flatMap((g) => tree.groups[g].members))
  const focusPens = focus.map((g) => tree.groups[g].pen)
  const restPens = focus.filter((g) => tree.groups[g].rest).map((g) => tree.groups[g].pen)
  return (
    <svg class="minimap" viewBox={`${b.x0 - pad} ${b.y0 - pad} ${b.x1 - b.x0 + 2 * pad} ${b.y1 - b.y0 + 2 * pad}`}>
      {pens.map((p) => {
        const on = focusPens.includes(p)
        const h = state.pens[p].hue
        return (
          <rect key={p} x={state.pens[p].x0} y={state.pens[p].y0} width={state.pens[p].x1 - state.pens[p].x0}
            height={state.pens[p].y1 - state.pens[p].y0} rx={8 * s} fill={on ? penFill(h) : 'none'}
            stroke={on ? penStroke(h) : '#c8c8c8'} stroke-width={(on ? 2.5 : 1) * s}
            stroke-dasharray={restPens.includes(p) ? `${6 * s} ${4 * s}` : undefined} />
        )
      })}
      {Object.entries(state.dots).map(([id, d]) => (
        <circle key={id} cx={d.x} cy={d.y} r={(inFocus.has(id) ? 3.5 : 2.5) * s} fill={inFocus.has(id) ? '#333' : '#bbb'} />
      ))}
    </svg>
  )
}

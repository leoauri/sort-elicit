import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { createPlayer } from './audio.js'
import { computeTree, summarize, syncElicitation } from './model.js'
import { SortStage } from './sort.jsx'
import { ElicitStage } from './elicit.jsx'

const PID = /^[A-Za-z0-9_-]{1,64}$/

export function App() {
  const pid = new URLSearchParams(location.search).get('p')
  if (!pid || !PID.test(pid)) return <Login />
  return <Session pid={pid} />
}

function Login() {
  const [value, setValue] = useState('')
  const ok = PID.test(value)
  return (
    <form
      class="login"
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) location.search = `?p=${encodeURIComponent(value)}`
      }}
    >
      <h1>Sort &amp; describe</h1>
      <label>
        Participant ID
        <input autofocus value={value} onInput={(e) => setValue(e.currentTarget.value.trim())} />
      </label>
      <p class="hint">Letters, digits, - and _ only.</p>
      <button class="primary" disabled={!ok}>Start</button>
    </form>
  )
}

function initialState(sounds) {
  const side = Math.sqrt(sounds.length) * 90
  const dots = {}
  for (const s of sounds) dots[s.id] = { x: Math.random() * side, y: Math.random() * side }
  return {
    version: 1,
    stage: 'sort',
    dots,
    pens: {},
    penCount: 0,
    hueBase: Math.random() * 360,
    played: [],
    hints: [],
    view: null,
    answers: {},
    pairMeta: {},
    pairs: [],
    queue: [],
    current: null,
    startedAt: Date.now(),
  }
}

function Session({ pid }) {
  const [sounds, setSounds] = useState(null)
  const [state, setState] = useState(null)
  const [error, setError] = useState(null)
  const [saveStatus, setSaveStatus] = useState('saved')
  const [playing, setPlaying] = useState(null)
  const player = useMemo(() => createPlayer(setPlaying), [])
  const logBuf = useRef([])
  const stateRef = useRef(null)
  stateRef.current = state

  const log = useCallback((type, data = {}) => {
    logBuf.current.push({ t: Date.now(), stage: stateRef.current?.stage, type, ...data })
  }, [])

  const update = useCallback((fn) => setState((s) => ({ ...s, ...fn(s) })), [])

  useEffect(() => {
    fetch(`api/session/${pid}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`server said ${r.status}`))))
      .then(({ sounds, state }) => {
        setSounds(sounds)
        setState(state ?? initialState(sounds))
        player.prefetch(sounds.map((s) => s.id))
        log('session', { resumed: !!state, ua: navigator.userAgent })
      })
      .catch((e) => setError(String(e.message ?? e)))
  }, [pid])

  const save = useCallback(
    async (keepalive = false) => {
      const s = stateRef.current
      if (!s) return
      const events = logBuf.current.splice(0)
      const summary = summarize(s, computeTree(s.dots, s.pens))
      const opts = { headers: { 'content-type': 'application/json' }, keepalive }
      try {
        setSaveStatus('saving')
        const r = await fetch(`api/session/${pid}`, { ...opts, method: 'PUT', body: JSON.stringify({ state: s, summary }) })
        if (!r.ok) throw new Error(r.status)
        if (events.length) {
          const l = await fetch(`api/log/${pid}`, { ...opts, method: 'POST', body: JSON.stringify(events) })
          if (!l.ok) throw new Error(l.status)
        }
        setSaveStatus('saved')
      } catch (e) {
        logBuf.current.unshift(...events)
        setSaveStatus('error')
      }
    },
    [pid],
  )

  useEffect(() => {
    if (!state) return
    setSaveStatus('pending')
    const h = setTimeout(save, 800)
    return () => clearTimeout(h)
  }, [state])

  useEffect(() => () => player.stop(), [])

  useEffect(() => {
    const flush = () => save(true)
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [save])

  const tree = useMemo(() => state && computeTree(state.dots, state.pens), [state?.dots, state?.pens])

  const markPlayed = useCallback(
    (id) => update((s) => (s.played.includes(id) ? {} : { played: [...s.played, id] })),
    [],
  )
  const play = useCallback((id) => {
    player.play(id)
    markPlayed(id)
    log('play', { sound: id })
  }, [])
  const playAll = useCallback((ids, group) => {
    player.playAll(ids)
    log('play-all', { group, sounds: ids })
  }, [])

  if (error) return <div class="message">Could not load session: {error}</div>
  if (!state) return <div class="message">Loading…</div>

  const toElicit = () => {
    player.stop()
    const sync = syncElicitation(state, tree)
    update(() => ({ ...sync, stage: 'elicit' }))
    log('stage', { to: 'elicit', pairs: sync.pairs.length, open: sync.queue.length })
  }
  const toSort = () => {
    player.stop()
    update(() => ({ stage: 'sort' }))
    log('stage', { to: 'sort' })
  }
  const finish = () => {
    player.stop()
    update(() => ({ stage: 'done', finishedAt: Date.now() }))
    log('stage', { to: 'done' })
  }

  const common = { state, update, tree, sounds, play, playAll, stop: player.stop, playing, log }

  return (
    <div class="shell">
      <header>
        <h1>Sort &amp; describe</h1>
        <ol class="steps">
          <li class={state.stage === 'sort' ? 'on' : ''}>1. Group the sounds</li>
          <li class={state.stage === 'elicit' ? 'on' : ''}>2. Describe the differences</li>
        </ol>
        <span class={`save ${saveStatus}`}>
          {{ saved: 'Saved', pending: '…', saving: 'Saving…', error: 'Not saved: check connection' }[saveStatus]}
        </span>
      </header>
      {state.stage === 'sort' && <SortStage {...common} onContinue={toElicit} />}
      {state.stage === 'elicit' && <ElicitStage {...common} onBack={toSort} onFinish={finish} />}
      {state.stage === 'done' && (
        <div class="message">
          <h2>Thank you</h2>
          <p>Your groups and descriptions have been saved. You can close this window.</p>
        </div>
      )}
    </div>
  )
}

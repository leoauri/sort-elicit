import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { watchAttention } from './attention.js'
import { createPlayer } from './audio.js'
import { deviceInfo, watchDevice } from './device.js'
import { createLog } from './log.js'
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
    startDots: dots, // where the sounds were to begin with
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
  const [logOk, setLogOk] = useState(true)
  const stateRef = useRef(null)
  stateRef.current = state
  const soundsRef = useRef(null)
  soundsRef.current = sounds

  const logger = useMemo(
    () => createLog(`api/log/${pid}`, { stage: () => stateRef.current?.stage, onStatus: setLogOk }),
    [pid],
  )
  const { log } = logger
  const update = useCallback((fn) => setState((s) => ({ ...s, ...fn(s) })), [])

  // A sound counts as heard once it has started.
  const outputLogged = useRef(false)
  const player = useMemo(() => createPlayer(setPlaying, (type, data) => {
    log(type, data)
    // Once a sound has ended: the latency isn't known before audio has run.
    if (type === 'sound-end' && !outputLogged.current) {
      outputLogged.current = true
      log('audio-output', player.output())
    }
    const s = stateRef.current
    if (type !== 'sound-start' || !s || s.played.includes(data.sound)) return
    const played = new Set([...s.played, data.sound])
    const all = soundsRef.current.every((x) => played.has(x.id))
    if (all) log('all-heard', { sounds: soundsRef.current.length })
    update((s) => ({
      played: s.played.includes(data.sound) ? s.played : [...s.played, data.sound],
      ...(all ? { allHeardAt: Date.now() } : {}),
    }))
  }), [])

  useEffect(() => {
    fetch(`api/session/${pid}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`server said ${r.status}`))))
      .then(({ sounds, state }) => {
        setSounds(sounds)
        const s = state ?? initialState(sounds)
        setState(s)
        player.prefetch(sounds.map((s) => s.id))
        log('session', {
          stage: s.stage, resumed: !!state, paused: !!s.pausedAt, sounds: sounds.length,
          visible: document.visibilityState === 'visible', focused: document.hasFocus(),
          app: __APP_VERSION__, labels: sounds.some((s) => s.name != null), ...deviceInfo(),
        })
        log('layout', { stage: s.stage, dots: s.dots, pens: s.pens })
      })
      .catch((e) => setError(String(e.message ?? e)))
  }, [pid])

  const save = useCallback(
    async (keepalive = false) => {
      const s = stateRef.current
      if (!s) return
      const summary = summarize(s, computeTree(s.dots, s.pens))
      const opts = { headers: { 'content-type': 'application/json' }, keepalive }
      try {
        setSaveStatus('saving')
        const r = await fetch(`api/session/${pid}`, { ...opts, method: 'PUT', body: JSON.stringify({ state: s, summary }) })
        if (!r.ok) throw new Error(r.status)
        setSaveStatus('saved')
      } catch (e) {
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

  useEffect(() => logger.start(), [logger])

  const loaded = !!state
  useEffect(() => {
    if (!loaded) return
    const unwatch = watchDevice(log)
    const stop = watchAttention(log, {
      onClose: () => player.stop(),
      onLeave: () => { logger.flushNow(); save(true) }, // the log first: the browser limits how much may be sent now
    })
    return () => { unwatch(); stop() }
  }, [loaded, logger, save])

  const tree = useMemo(() => state && computeTree(state.dots, state.pens), [state?.dots, state?.pens])

  const play = useCallback((id) => {
    log('play', { sound: id })
    player.play(id)
  }, [])
  const playAll = useCallback((ids, group) => {
    log('play-all', { group, sounds: ids })
    player.playAll(ids)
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

  // For the experimenter, when the participant steps away. Kept in the session, so
  // a reload stays paused.
  const pause = () => {
    log('pause')
    player.stop()
    update(() => ({ pausedAt: Date.now() }))
  }
  const resume = () => {
    log('resume', { ms: Date.now() - state.pausedAt })
    update(() => ({ pausedAt: null }))
  }
  const paused = !!state.pausedAt && state.stage !== 'done'

  const common = { state, update, tree, sounds, play, playAll, stop: player.stop, playing, log, pause }

  return (
    <div class="shell">
      {(saveStatus === 'error' || !logOk) && <div class="save-error">Not saved: check connection</div>}
      <div class="stage" inert={paused}>
        {state.stage === 'sort' && <SortStage {...common} onContinue={toElicit} />}
        {state.stage === 'elicit' && <ElicitStage {...common} onBack={toSort} onFinish={finish} />}
        {state.stage === 'done' && (
          <div class="message">
            <h2>Thank you</h2>
            <p>Your groups and descriptions have been saved. You can close this window.</p>
          </div>
        )}
      </div>
      {paused && (
        <div class="paused" role="dialog" aria-label="Paused">
          <h2>Paused</h2>
          <button class="primary" onClick={resume}>Resume</button>
        </div>
      )}
    </div>
  )
}

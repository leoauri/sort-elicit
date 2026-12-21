// One-voice player: starting a sound stops whatever was playing.
//
// `onChange(id)` gives the sound now playing (or null). `onEvent(type, data)`
// reports what was really played: `sound-start`, `sound-end` (`ms` it played
// for, `completed` unless it was cut off) and `sound-failed`.

export function createPlayer(onChange, onEvent = () => {}) {
  let ctx = null
  const raw = new Map() // id -> Promise<ArrayBuffer>
  const decoded = new Map() // id -> Promise<AudioBuffer>
  const sources = new Map() // every source started and not yet ended -> { id, at }
  let token = 0

  // A context made before any user gesture starts suspended, but it can
  // already decode; playOne resumes it on the first click.
  const getCtx = () => {
    if (!ctx) {
      // iOS mutes Web Audio with the ring/silent switch unless the page
      // declares itself a playback app (Safari 17+; ignored elsewhere).
      if (navigator.audioSession) navigator.audioSession.type = 'playback'
      ctx = new AudioContext()
    }
    return ctx
  }

  // Cache a promise, but forget it if it fails so a later call retries.
  const cached = (map, id, make) => {
    if (!map.has(id)) {
      const p = make()
      map.set(id, p)
      p.catch(() => { if (map.get(id) === p) map.delete(id) })
    }
    return map.get(id)
  }

  // Downloads run a few at a time, in the order asked for; a sound about to
  // play skips the queue (see hurry).
  const MAX_DOWNLOADS = 4
  const waiting = [] // [{ id, start }] not yet started
  let active = 0

  const pump = () => {
    while (active < MAX_DOWNLOADS && waiting.length) waiting.shift().start()
  }

  const download = (id) => new Promise((resolve, reject) => {
    const start = () => {
      active++
      fetch(`audio/${id}`)
        .then((r) => {
          if (!r.ok) throw new Error(`audio ${id}: ${r.status}`)
          return r.arrayBuffer()
        })
        .then(resolve, reject)
        .finally(() => {
          active--
          pump()
        })
    }
    waiting.push({ id, start })
    pump()
  })

  const fetchRaw = (id) => cached(raw, id, () => download(id))

  // Start this sound's download now if it is still queued.
  const hurry = (id) => {
    const i = waiting.findIndex((w) => w.id === id)
    if (i >= 0) waiting.splice(i, 1)[0].start()
  }

  // Decoded buffers are kept for the session; the downloaded bytes are
  // dropped once decoded.
  const decode = (id) => cached(decoded, id, () =>
    fetchRaw(id).then(async (b) => {
      const buf = await getCtx().decodeAudioData(b.slice(0))
      raw.delete(id)
      return buf
    }))

  // Report a source's end, once.
  const ended = (src, completed) => {
    const s = sources.get(src)
    if (!sources.delete(src)) return
    onEvent('sound-end', { sound: s.id, ms: Date.now() - s.at, completed })
  }

  function stop() {
    token++
    for (const src of [...sources.keys()]) {
      try { src.stop() } catch {}
      ended(src, false)
    }
    onChange(null)
  }

  async function playOne(id, t) {
    const pending = decode(id)
    pending.catch(() => {}) // handled below, unless superseded first
    hurry(id)
    getCtx()
    if (ctx.state !== 'running') await ctx.resume()
    if (t !== token) return false
    const buf = await pending
    if (t !== token) return false
    return new Promise((resolve) => {
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(ctx.destination)
      src.onended = () => {
        ended(src, true)
        resolve(t === token)
      }
      src.start()
      sources.set(src, { id, at: Date.now() })
      onChange(id)
      onEvent('sound-start', { sound: id, duration: Math.round(buf.duration * 1000) })
    })
  }

  async function play(id) {
    stop()
    const t = token
    try {
      await playOne(id, t)
    } catch (e) {
      console.error(e)
      onEvent('sound-failed', { sound: id, error: String(e?.message ?? e) })
    }
    if (t === token) onChange(null)
  }

  async function playAll(ids, gap = 0.35) {
    stop()
    const t = token
    for (const id of ids) {
      const ok = await playOne(id, t).catch((e) => {
        onEvent('sound-failed', { sound: id, error: String(e?.message ?? e) })
        return false
      })
      if (!ok) return
      await new Promise((r) => setTimeout(r, gap * 1000))
      if (t !== token) return
    }
    if (t === token) onChange(null)
  }

  // Fetch and decode everything up front.
  const prefetch = (ids) => ids.forEach((id) => decode(id).catch((e) => console.warn(e)))

  // The browser's audio output (latencies in seconds, where it reports them).
  const output = () => ctx && { sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency }

  return { play, playAll, stop, prefetch, output }
}

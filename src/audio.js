// One-voice player: starting a sound stops whatever was playing.

export function createPlayer(onChange) {
  let ctx = null
  const raw = new Map() // id -> Promise<ArrayBuffer>
  const decoded = new Map() // id -> Promise<AudioBuffer>
  let source = null
  let token = 0

  const fetchRaw = (id) => {
    if (!raw.has(id)) raw.set(id, fetch(`/audio/${id}`).then((r) => {
      if (!r.ok) throw new Error(`audio ${id}: ${r.status}`)
      return r.arrayBuffer()
    }))
    return raw.get(id)
  }

  const decode = (id) => {
    if (!decoded.has(id)) decoded.set(id, fetchRaw(id).then((b) => ctx.decodeAudioData(b.slice(0))))
    return decoded.get(id)
  }

  function stop() {
    token++
    if (source) {
      try { source.stop() } catch {}
      source = null
    }
    onChange(null)
  }

  async function playOne(id, t) {
    ctx ??= new AudioContext()
    if (ctx.state === 'suspended') await ctx.resume()
    const buf = await decode(id)
    if (t !== token) return false
    return new Promise((resolve) => {
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(ctx.destination)
      src.onended = () => {
        if (source === src) source = null
        resolve(t === token)
      }
      source = src
      onChange(id)
      src.start()
    })
  }

  async function play(id) {
    stop()
    const t = token
    try {
      await playOne(id, t)
    } catch (e) {
      console.error(e)
    }
    if (t === token) onChange(null)
  }

  async function playAll(ids, gap = 0.35) {
    stop()
    const t = token
    for (const id of ids) {
      if (!(await playOne(id, t).catch(() => false))) return
      await new Promise((r) => setTimeout(r, gap * 1000))
      if (t !== token) return
    }
    if (t === token) onChange(null)
  }

  return { play, playAll, stop, prefetch: (ids) => ids.forEach((id) => fetchRaw(id).catch(() => {})) }
}

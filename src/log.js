// The event log. Events are sent about once a second, apart from the session
// state, and kept until the server has them. Each carries `run` (new for every
// page load) and `n` (counting up within it): a batch whose reply got lost is
// sent again, so the same (run, n) can appear twice in the file.

const EVERY = 1000 // ms between sends
const RETRY = 5000 // ms to wait after a failed send

export function createLog(url, { stage = () => undefined, onStatus = () => {} } = {}) {
  const run = Math.random().toString(36).slice(2, 10)
  let n = 0
  let pending = []
  let sending = false
  let notBefore = 0

  const log = (type, data = {}) => {
    pending.push({ t: Date.now(), run, n: n++, stage: stage(), type, ...data })
  }

  async function send(keepalive) {
    const batch = pending
    if (!batch.length) return
    pending = [...batch] // so that events logged from now on aren't in `batch`
    try {
      const r = await fetch(url, {
        method: 'POST', keepalive, headers: { 'content-type': 'application/json' }, body: JSON.stringify(batch),
      })
      if (!r.ok) throw new Error(r.status)
      const sent = new Set(batch)
      pending = pending.filter((e) => !sent.has(e))
      onStatus(true)
    } catch {
      notBefore = Date.now() + RETRY
      onStatus(false)
    }
  }

  async function flush() {
    if (sending || Date.now() < notBefore) return
    sending = true
    await send(false)
    sending = false
  }

  // For when the page may be about to go: send everything the server hasn't
  // confirmed, without waiting for a send already under way.
  const flushNow = () => send(true)

  const start = () => {
    const h = setInterval(flush, EVERY)
    return () => clearInterval(h)
  }

  return { log, flush, flushNow, start }
}

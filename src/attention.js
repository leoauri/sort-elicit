// Logs when the participant may not be attending to the page: the window losing
// focus, the tab being hidden, and stretches without any input.

export const IDLE = 2000 // ms without input before it is logged
const INPUT = ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'touchmove', 'gesturechange', 'keydown', 'input']

// `idle` is logged once IDLE has passed, with `since` the time of the last
// input; `active` at the next input, with `ms` the time between the two.
export function createIdle(log, now = Date.now) {
  let last = now()
  let idle = false
  const check = () => {
    if (idle || now() - last < IDLE) return
    idle = true
    log('idle', { since: last })
  }
  const input = (by) => {
    check() // timers may not have run, e.g. while the computer slept
    const t = now()
    if (idle) log('active', { ms: t - last, by })
    idle = false
    last = t
  }
  return { check, input }
}

// Start watching; returns a function that stops. `onLeave` runs when the page is
// hidden or closed, after that has been logged.
export function watchAttention(log, { onClose = () => {}, onLeave = () => {} } = {}) {
  const idle = createIdle(log)
  let at = null
  const onInput = (e) => {
    // Browsers may report a move when only the page under the pointer moved.
    if (e.type === 'pointermove') {
      const p = `${e.screenX},${e.screenY}`
      if (p === at) return
      at = p
    }
    idle.input(e.type)
  }
  const onFocus = () => log('focus', { focused: true })
  const onBlur = () => log('focus', { focused: false })
  const onVisibility = () => {
    const visible = document.visibilityState === 'visible'
    log('visibility', { visible })
    if (!visible) onLeave()
  }
  const onHide = () => { onClose(); log('page-hide'); onLeave() }
  const onShow = (e) => { if (e.persisted) log('page-show') } // back from the browser's page cache

  const opts = { capture: true, passive: true }
  for (const type of INPUT) window.addEventListener(type, onInput, opts)
  window.addEventListener('focus', onFocus)
  window.addEventListener('blur', onBlur)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onHide)
  window.addEventListener('pageshow', onShow)
  const h = setInterval(idle.check, 250)
  return () => {
    clearInterval(h)
    for (const type of INPUT) window.removeEventListener(type, onInput, opts)
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('blur', onBlur)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', onHide)
    window.removeEventListener('pageshow', onShow)
  }
}

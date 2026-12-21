// What the participant's browser and screen are like, for the event log.

const mq = (q) => matchMedia(q).matches

const windowInfo = () => ({
  window: { w: innerWidth, h: innerHeight },
  screen: { w: screen.width, h: screen.height },
  dpr: devicePixelRatio, // changes with browser zoom too
})

export const deviceInfo = () => ({
  ua: navigator.userAgent,
  ...windowInfo(),
  // The main input is a finger; what is really used is logged as `input-type`.
  coarse: mq('(pointer: coarse)'),
  touchPoints: navigator.maxTouchPoints, // above 0 on a "Mac" means an iPad
  languages: [...(navigator.languages ?? [])],
})

// Log changes of window size (once they stop) and of the kind of pointer used.
// Returns a function that stops.
export function watchDevice(log) {
  let h, last = JSON.stringify(windowInfo()), pointer = null
  const onResize = () => {
    clearTimeout(h)
    h = setTimeout(() => {
      const info = windowInfo()
      if (JSON.stringify(info) === last) return
      last = JSON.stringify(info)
      log('resize-window', info)
    }, 500)
  }
  const onDown = (e) => {
    if (e.pointerType === pointer) return
    pointer = e.pointerType
    log('input-type', { pointer })
  }
  window.addEventListener('resize', onResize)
  window.addEventListener('pointerdown', onDown, true)
  return () => {
    clearTimeout(h)
    window.removeEventListener('resize', onResize)
    window.removeEventListener('pointerdown', onDown, true)
  }
}

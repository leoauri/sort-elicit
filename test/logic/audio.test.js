import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createPlayer } from '../../src/audio.js'

// Let everything already due (promise callbacks included) run.
const tick = () => new Promise((r) => setImmediate(r))

let ctx, fetches, decodes, failFetch, failDecode, shown, player

// Stand-ins for the browser's audio. A sound plays until it is stopped or
// `end` is called; `ctx.live` holds those playing.
class FakeContext {
  constructor() { ctx = this; this.state = 'running'; this.live = []; this.resumed = 0 }
  resume() {
    this.resumed++
    return new Promise((resolve) => { this.finishResume = () => { this.state = 'running'; resolve() } })
  }
  async decodeAudioData(bytes) {
    const id = new TextDecoder().decode(bytes)
    decodes.push(id)
    if (failDecode.delete(id)) throw new Error('bad audio')
    return id
  }
  createBufferSource() {
    const src = {
      connect() {},
      start: () => { this.live.push(src) },
      stop: () => src.end(),
      end: () => { this.live = this.live.filter((s) => s !== src); queueMicrotask(src.onended) },
    }
    return src
  }
}

const live = () => ctx.live.map((s) => s.buffer)

beforeEach((t) => {
  fetches = []; decodes = []; failFetch = new Set(); failDecode = new Set(); shown = null; ctx = null
  globalThis.AudioContext = FakeContext
  t.mock.method(globalThis, 'fetch', async (url) => {
    const id = url.replace('audio/', '')
    fetches.push(id)
    return failFetch.delete(id) ? new Response('', { status: 503 }) : new Response(id)
  })
  t.mock.method(console, 'warn', () => {})
  t.mock.method(console, 'error', () => {})
  player = createPlayer((id) => { shown = id })
})

test('prefetched sounds are decoded before they are played, and only once', async () => {
  player.prefetch(['a', 'b'])
  await tick()
  assert.deepEqual(decodes, ['a', 'b'])
  player.play('b')
  await tick()
  assert.deepEqual(live(), ['b'])
  player.play('b')
  await tick()
  assert.deepEqual(live(), ['b'])
  assert.deepEqual(fetches, ['a', 'b'])
  assert.deepEqual(decodes, ['a', 'b'])
})

test('a sound that failed to download is fetched again when played', async () => {
  failFetch.add('a')
  player.prefetch(['a'])
  await tick()
  assert.deepEqual(decodes, [])
  player.play('a')
  await tick()
  assert.deepEqual(fetches, ['a', 'a'])
  assert.deepEqual(live(), ['a'])
})

test('a sound that failed to decode is decoded again when played', async () => {
  failDecode.add('a')
  player.prefetch(['a'])
  await tick()
  player.play('a')
  await tick()
  assert.deepEqual(decodes, ['a', 'a'])
  assert.deepEqual(live(), ['a'])
})

test('playing a sound stops the one before', async () => {
  player.play('a')
  await tick()
  player.play('b')
  await tick()
  assert.deepEqual(live(), ['b'])
  assert.equal(shown, 'b')
})

test('stop silences play-all for good', async () => {
  player.playAll(['a', 'b'], 0)
  await tick()
  assert.deepEqual(live(), ['a'])
  player.stop()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(live(), [])
  assert.equal(shown, null)
})

test('play-all goes on to the next sound when one ends', async () => {
  const all = player.playAll(['a', 'b'], 0)
  await tick()
  ctx.live[0].end()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(live(), ['b'])
  ctx.live[0].end()
  await all
  assert.equal(shown, null)
})

// 'interrupted' is what iOS reports after a call or a switch to another app.
for (const state of ['suspended', 'interrupted']) {
  test(`playing resumes ${state} audio first`, async () => {
    player.prefetch(['a'])
    await tick()
    ctx.state = state
    player.play('a')
    await tick()
    assert.equal(ctx.resumed, 1)
    assert.deepEqual(live(), [])
    ctx.finishResume()
    await tick()
    assert.deepEqual(live(), ['a'])
  })
}

test('a sound stopped while audio is still resuming never starts', async () => {
  player.prefetch(['a'])
  await tick()
  ctx.state = 'suspended'
  player.play('a')
  await tick()
  player.stop()
  ctx.finishResume()
  await tick()
  assert.deepEqual(live(), [])
  assert.equal(shown, null)
})

test('what was played is reported, with whether it was cut off', async () => {
  const seen = []
  player = createPlayer(() => {}, (type, d) => seen.push([type, d.sound, d.completed]))
  failDecode.add('c')
  player.play('a')
  await tick()
  player.play('b')
  await tick()
  ctx.live[0].end()
  await tick()
  player.play('c')
  await tick()
  assert.deepEqual(seen, [
    ['sound-start', 'a', undefined], ['sound-end', 'a', false],
    ['sound-start', 'b', undefined], ['sound-end', 'b', true],
    ['sound-failed', 'c', undefined],
  ])
})

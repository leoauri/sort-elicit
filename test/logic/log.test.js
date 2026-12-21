import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createIdle } from '../../src/attention.js'
import { createLog } from '../../src/log.js'

const kinds = (sent) => sent.map((b) => b.map((e) => e.type))

test('events are kept and sent again after a failure, and not once confirmed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const sent = [], status = []
  let ok = false
  t.mock.method(globalThis, 'fetch', async (_, o) => { sent.push(JSON.parse(o.body)); return new Response('', { status: ok ? 200 : 503 }) })
  const l = createLog('x', { stage: () => 'sort', onStatus: (s) => status.push(s) })
  l.log('a')
  await l.flush()
  l.log('b')
  await l.flush() // too soon after the failure
  ok = true
  t.mock.timers.tick(5000)
  await l.flush()
  await l.flush()
  assert.deepEqual(kinds(sent), [['a'], ['a', 'b']])
  assert.deepEqual(status, [false, true])
  assert.deepEqual(sent[1].map((e) => [e.n, e.stage]), [[0, 'sort'], [1, 'sort']])
  assert.equal(sent[1][0].run, sent[1][1].run)
})

test('closing the page sends what is not confirmed; later events are not lost', async (t) => {
  const sent = [], replies = []
  t.mock.method(globalThis, 'fetch', (_, o) => {
    sent.push(JSON.parse(o.body))
    return new Promise((r) => replies.push(() => r(new Response(''))))
  })
  const l = createLog('x')
  l.log('a')
  const first = l.flush()
  l.log('b')
  const last = l.flushNow()
  l.log('c')
  replies.forEach((r) => r())
  await Promise.all([first, last])
  l.flush()
  assert.deepEqual(kinds(sent), [['a'], ['a', 'b'], ['c']])
})

test('idle stretches are measured from the last input', () => {
  let t = 0
  const out = []
  const idle = createIdle((type, data) => out.push([type, data]), () => t)
  t = 1500; idle.check(); idle.input('pointermove')
  t = 3400; idle.check()
  assert.deepEqual(out, [])
  t = 3600; idle.check(); idle.check()
  t = 9500; idle.input('keydown')
  t = 99500; idle.input('wheel') // no check ran in between
  assert.deepEqual(out, [
    ['idle', { since: 1500 }], ['active', { ms: 8000, by: 'keydown' }],
    ['idle', { since: 9500 }], ['active', { ms: 90000, by: 'wheel' }],
  ])
})

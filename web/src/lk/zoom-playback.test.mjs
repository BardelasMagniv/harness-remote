import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignZoomVoices, createZoomPlayback, zoomLanguage } from './zoom-playback.ts'

const seats = [
  { key: 'session-two', text: 'I finished the review.' },
  { key: 'session-one', text: 'I am checking the project.' },
  { key: 'session-three', text: 'אני ממתין לתשובה.' },
]
const voices = [
  { id: 'A', language: 'en-GB' },
  { id: 'B', language: 'en-US' },
  { id: 'C', language: 'he-IL' },
]

test('voice assignment is distinct where possible, order independent and language matched', () => {
  const map = assignZoomVoices(seats, voices, 'auto')
  assert.equal(zoomLanguage(seats[2].text, 'auto'), 'he-IL')
  assert.equal(zoomLanguage(seats[2].text, 'en'), 'en-US')
  assert.equal(map.get('session-three'), 'C')
  assert.notEqual(map.get('session-one'), map.get('session-two'))
  assert.deepEqual(map, assignZoomVoices([...seats].reverse(), [...voices].reverse(), 'auto'))
  assert.equal(assignZoomVoices(seats, voices.slice(0, 2), 'auto').has('session-three'), false)
})

function fixture() {
  const requests = [], snapshots = [], timers = new Map()
  let id = 0
  const playback = createZoomPlayback({
    speak(text, options, events) {
      const request = { text, options, events, cancelled: false }
      requests.push(request)
      return () => { request.cancelled = true }
    },
    publish: (snapshot) => snapshots.push(snapshot),
    schedule(fn) { const key = ++id; timers.set(key, fn); return () => timers.delete(key) },
  })
  playback.start(seats, voices)
  return { playback, requests, state: () => snapshots.at(-1), advance: () => [...timers.values()].forEach((fn) => fn()) }
}

test('the ring follows device start and end, not an estimated speech timer', () => {
  const { requests, state } = fixture()
  assert.equal(requests[0].text, seats[0].text)
  assert.equal(state().active.key, seats[0].key)
  assert.equal(state().speaking, false)
  requests[0].events.start()
  assert.equal(state().speaking, true)
  requests[0].events.done()
  assert.equal(state().active.key, seats[1].key)
  assert.equal(state().speaking, false)
  assert.equal(requests[1].text, seats[1].text)
  assert.notEqual(requests[0].options.voice, requests[1].options.voice)
})

test('mute and skip cancel current audio and ignore late start/end events', () => {
  const { playback, requests, state, advance } = fixture()
  requests[0].events.start()
  playback.configure({ muted: true })
  assert.equal(requests[0].cancelled, true)
  assert.equal(state().speaking, false)
  requests[0].events.done()
  playback.next()
  assert.equal(state().active.key, seats[1].key)
  assert.equal(requests.length, 1)
  advance()
  assert.equal(state().active.key, seats[2].key)
  playback.configure({ muted: false, rate: 1.25, volume: 0.4 })
  assert.deepEqual(requests[1].options, { language: 'he-IL', voice: 'C', rate: 1.25, volume: 0.4 })
  playback.pause()
  requests[1].events.start()
  assert.equal(state().speaking, false)
  assert.equal(state().running, false)
  playback.resume()
  requests[2].events.start()
  requests[2].events.done()
  assert.equal(state().finished, true)
})

test('a device error leaves the same caption visible before advancing', () => {
  const { requests, state, advance } = fixture()
  requests[0].events.unavailable()
  assert.equal(state().active.key, seats[0].key)
  assert.equal(state().speaking, false)
  assert.equal(state().unavailable, true)
  advance()
  assert.equal(state().active.key, seats[1].key)
})

test('a generated speech engine can play without an installed device voice', () => {
  const engine = [], player = createZoomPlayback({ speak(text, options) { engine.push({ text, ...options }); return () => {} }, publish() {} })
  player.configure({ engine: 'babble' })
  player.start(seats, [])
  assert.equal(engine[0].engine, 'babble')
  assert.equal(engine[0].voice, '')
  assert.equal(engine[0].key, seats[0].key)
  player.dispose()
})

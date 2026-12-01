import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendDictation, replySpeechLanguage, splitSpeechText } from './voice-text.ts'
import { nativeLiveReply, voiceMatchesPlayback } from './voice-live-protocol.ts'
import { createVoiceActivity } from './voice-activity.ts'

test('dictation keeps the current draft and inserts no empty utterance', () => {
  assert.equal(appendDictation('existing', '  שלום '), 'existing שלום')
  assert.equal(appendDictation('existing\n', 'new'), 'existing\nnew')
  assert.equal(appendDictation('existing', '   '), 'existing')
})

test('speaking language follows the dominant alphabet', () => {
  assert.equal(replySpeechLanguage('שלום, מה נשמע? API 123'), 'he-IL')
  assert.equal(replySpeechLanguage('An English sentence with שלום'), 'en-US')
  assert.equal(replySpeechLanguage('123 😊'), 'en-US')
})

test('long speech is broken at boundaries without dropping content', () => {
  const text = 'Before the boundary. The rest can be spoken.'
  const chunks = splitSpeechText(text, 24)
  assert.ok(chunks.every(x => x.length <= 24))
  assert.equal(chunks.join(' '), text)
})

test('live reads only the final assistant text from the exact delegated turn', () => {
  const message = (runId, role, ...texts) => ({
    info: { role }, taskdesk: { runId }, parts: texts.map(([type, text]) => ({ type, text }))
  })
  const timeline = [
    message('target', 'assistant', ['text', 'early']),
    message('target', 'assistant', ['reasoning', 'not spoken'], ['text', 'final'], ['text', 'answer']),
    message('target', 'user', ['text', 'user']),
    message('unrelated', 'assistant', ['text', 'wrong turn'])
  ]
  assert.equal(nativeLiveReply(timeline, 'target'), 'final\nanswer')
  assert.equal(nativeLiveReply(timeline, 'missing'), '')
})

test('phone or desktop never sends recognized reply echo back to the agent', () => {
  assert.ok(voiceMatchesPlayback('VOICE test!', 'The voice test is ready.'))
  assert.ok(voiceMatchesPlayback('שלום עולם', 'אמרתי: שָלוֹם עוֹלָם!'))
  assert.ok(!voiceMatchesPlayback('Stop', 'Okay, I can stop.'))
  assert.ok(!voiceMatchesPlayback('Check the tests', 'The voice test is ready.'))
})

test('voice detection requires sustained speech and a full 1.2 seconds of silence', () => {
  const activity = createVoiceActivity()
  assert.equal(activity(0.004, 0), null)
  assert.equal(activity(0.10, 20), null)
  assert.equal(activity(0.004, 80), null)
  assert.equal(activity(0.1, 100), null)
  assert.equal(activity(0.1, 245), "started")
  assert.equal(activity(0.02, 600), null)
  assert.equal(activity(0.004, 1799), null)
  assert.equal(activity(0.004, 1800), "ended")
})

test('Android draft and Live use the private Whisper route when intended', async (t) => {
  const nativeCalls = []
  const audio = new Blob(['sample'], { type: 'audio/webm;codecs=opus' })
  let stopped = false
  let offline = () => ({ text: 'On-device voice' })
  let rms = 0
  let time = 0
  let tick
  let keepAlive
  let mediaStarts = 0
  class Recorder {
    static isTypeSupported(type) { return type === audio.type }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable({ data: audio })
      this.onstop()
    }
  }
  const replace = (obj, key, value) => {
    const previous = Object.getOwnPropertyDescriptor(obj, key)
    Object.defineProperty(obj, key, { configurable: true, writable: true, value })
    t.after(() => previous ? Object.defineProperty(obj, key, previous) : Reflect.deleteProperty(obj, key))
  }
  replace(globalThis, 'androidBridge', {})
  replace(globalThis, 'window', globalThis)
  replace(globalThis, 'MediaRecorder', Recorder)
  replace(globalThis, 'AudioContext', class {
    createMediaStreamSource() { return { connect() {} } }
    createAnalyser() { return { getFloatTimeDomainData(frame) { frame.fill(rms) } } }
    async resume() {}
    async close() { tick = undefined }
  })
  replace(globalThis, 'performance', { now: () => time })
  replace(globalThis, 'setInterval', (callback, delay) => {
    if (delay === 2_000) { keepAlive = callback; return 1 }
    tick = callback
    return 0
  })
  replace(globalThis, 'clearInterval', (id) => { if (id === 1) keepAlive = undefined })
  replace(globalThis, 'Capacitor', {
    PluginHeaders: [{ name: 'LkVoice', methods: ['microphone', 'dictate', 'endDictation', 'renewDictation'].map((name) => ({ name, rtype: 'promise' })) }],
    async nativePromise(_plugin, method, input) {
      nativeCalls.push([method, input])
      return method === 'dictate' ? offline() : undefined
    }
  })
  replace(navigator, 'mediaDevices', {
    async getUserMedia() {
      mediaStarts += 1
      return { getTracks: () => [{ stop() { stopped = true } }] }
    }
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'Whisper text' }))
  const { startDictation, createLiveListener } = await import('./voice-device.ts')
  const dictation = await startDictation('he-IL', new AbortController().signal)
  assert.equal(fetch.mock.callCount(), 0)
  dictation.finish(false)
  assert.equal(await dictation.text, 'Whisper text')
  assert.deepEqual(nativeCalls.map(([method]) => method), ['microphone'])
  assert.equal(stopped, true)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, request] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://ax42.tail833b45.ts.net:8447/v1/stt?lang=he')
  assert.equal(request.method, 'POST')
  assert.equal(request.headers['Content-Type'], audio.type)
  assert.equal(request.body.size, audio.size)

  const signal = new AbortController().signal
  const { listen, close } = createLiveListener()
  assert.equal(await listen('en-US', signal), 'On-device voice')
  const firstId = nativeCalls.find(([method]) => method === 'dictate')[1].id
  keepAlive()
  await new Promise(setImmediate)
  assert.deepEqual(nativeCalls.at(-1), ['renewDictation', { id: firstId }])
  assert.equal(await listen('en-US', signal), 'On-device voice')
  assert.equal(nativeCalls.at(-1)[1].id, firstId, 'reuse the recognizer after a completed turn')
  assert.equal(mediaStarts, 1)

  const interrupted = new AbortController()
  const pending = Promise.withResolvers()
  offline = () => pending.promise
  const interruptedTurn = listen('en-US', interrupted.signal)
  await new Promise(setImmediate)
  interrupted.abort()
  pending.resolve({ text: 'Late transcription must not be sent' })
  await assert.rejects(interruptedTurn, { name: 'AbortError' })
  assert.deepEqual(nativeCalls.at(-1), ['endDictation', { id: firstId }])
  assert.equal(keepAlive, undefined, 'mute stops the native lease')

  offline = () => ({ text: 'On-device voice' })
  assert.equal(await listen('en-US', signal), 'On-device voice')
  const secondId = nativeCalls.at(-1)[1].id
  assert.notEqual(secondId, firstId, 'unmute does not reuse a canceled recognizer')
  close()
  close()
  await new Promise(setImmediate)
  assert.deepEqual(nativeCalls.at(-1), ['endDictation', { id: secondId }])
  assert.equal(nativeCalls.filter(([method]) => method === 'endDictation').length, 2, 'closing an idle call releases its recognizer exactly once')
  assert.equal(keepAlive, undefined)

  offline = () => { throw Object.assign(new Error("Language unavailable"), { code: 'OFFLINE_RECOGNITION_UNAVAILABLE' }) }
  function pulse(timestamp, volume) { time = timestamp; rms = volume; tick() }
  for (const [index, language] of ['en-US', 'he-IL'].entries()) {
    const turn = listen(language, signal)
    await new Promise(setImmediate)
    pulse(0, 0.09)
    pulse(160, 0.09)
    pulse(1359, 0.005)
    assert.equal(fetch.mock.callCount(), index + 1, 'do not transcribe before the end of the turn')
    pulse(1360, 0.005)
    assert.equal(await turn, 'Whisper text')
    assert.equal(fetch.mock.calls[index + 1].arguments[0], 'https://ax42.tail833b45.ts.net:8447/v1/stt?lang=auto')
  }
  assert.equal(nativeCalls.filter(([method]) => method === 'dictate').length, 5, 'do not retry a missing pack between turns')
  assert.equal(keepAlive, undefined, 'Whisper fallback does not keep the on-device recognizer alive')
  const muted = new AbortController()
  const mutedTurn = listen('en-US', muted.signal)
  await new Promise(setImmediate)
  muted.abort()
  assert.equal(await mutedTurn, '')
  assert.equal(fetch.mock.callCount(), 3, 'muting must discard the recording')
  offline = () => { throw new Error('Microphone permission is denied.') }
  await assert.rejects(createLiveListener().listen('en-US', signal), /permission is denied/)
  assert.equal(fetch.mock.callCount(), 3, 'do not fall back on a permission error')
})

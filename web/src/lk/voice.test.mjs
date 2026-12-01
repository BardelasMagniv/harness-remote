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

test('Android draft dictation requests the mic and sends held audio to private Whisper', async (t) => {
  const nativeCalls = []
  const audio = new Blob(['sample'], { type: 'audio/webm;codecs=opus' })
  let stopped = false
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
  replace(globalThis, 'Capacitor', {
    PluginHeaders: [{ name: 'LkVoice', methods: ['microphone', 'dictate'].map((name) => ({ name, rtype: 'promise' })) }],
    async nativePromise(_plugin, method) {
      nativeCalls.push(method)
      return method === 'dictate' ? { text: 'Wrong transport' } : undefined
    }
  })
  replace(navigator, 'mediaDevices', {
    async getUserMedia() { return { getTracks: () => [{ stop() { stopped = true } }] } }
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'Whisper text' }))
  const { startDictation } = await import('./voice-device.ts')
  const dictation = await startDictation('he-IL', new AbortController().signal)
  assert.equal(fetch.mock.callCount(), 0)
  dictation.finish(false)
  assert.equal(await dictation.text, 'Whisper text')
  assert.deepEqual(nativeCalls, ['microphone'])
  assert.equal(stopped, true)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, request] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://ax42.tail833b45.ts.net:8447/v1/stt?lang=he')
  assert.equal(request.method, 'POST')
  assert.equal(request.headers['Content-Type'], audio.type)
  assert.equal(request.body.size, audio.size)
})

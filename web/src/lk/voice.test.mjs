import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendDictation, replySpeechLanguage, splitSpeechText } from './voice-text.ts'
import { liveContextText, liveDelegationRequest, nativeLiveReply } from './voice-live-protocol.ts'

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

test('only scoped client delegation can submit a native turn', () => {
  const event = { type: 'delegation.created', item: { type: 'delegation', target: 'client', id: 'de_123', content: [
    { type: 'input_text', text: ' Check the docs. ' }, { type: 'other', text: 'Ignore this.' }
  ] } }
  assert.deepEqual(liveDelegationRequest(event), { id: 'de_123', text: 'Check the docs.' })
  assert.equal(liveDelegationRequest({ ...event, item: { ...event.item, target: 'server' } }), null)
  assert.equal(liveDelegationRequest({ ...event, item: { ...event.item, content: [] } }), null)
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

test('oversized Live answers fit the broker without breaking Unicode', () => {
  const excerpt = liveContextText('א📞'.repeat(10_000))
  assert.ok(Buffer.byteLength(excerpt) <= 32_768)
  assert.ok(!excerpt.includes('\uFFFD'))
  assert.match(excerpt, /The full reply is available in the chat\.$/)
})

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createZoomTts } from './server.mjs'

test('Zoom TTS rejects other peers, origins and unapproved text, and caches valid PCM', async () => {
  const phrase = 'Posted a reply.'
  const pcm = Buffer.alloc(48); pcm.write('RIFF')
  const calls = []
  const server = createZoomTts({ login: 'owner-synthetic', captions: new Set([phrase]), synthesize: async (...args) => { calls.push(args); return pcm } })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const path = `http://127.0.0.1:${server.address().port}/v1/tts`
  const headers = { origin: 'lkchats://app', 'tailscale-user-login': 'owner-synthetic', 'x-forwarded-for': '100.64.0.23', 'content-type': 'application/json' }
  const post = (overrides = {}, text = phrase, engine = 'supertonic') => fetch(path, { method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify({ engine, slot: 2, text }) })
  try {
    for (const override of [{ origin: 'https://other.example' }, { 'tailscale-user-login': 'other' }, { 'x-forwarded-for': '127.0.0.1' },
      { 'x-forwarded-for': '100.113.127.95' }, { 'x-forwarded-for': '100.64.0.23, 127.0.0.1' }]) {
      const result = await post(override)
      assert.equal(result.status, 403)
      assert.equal(result.headers.get('access-control-allow-origin'), null)
    }
    assert.equal((await post({}, 'synthetic arbitrary tool text')).status, 422)
    assert.equal((await post({}, phrase, 'system-command')).status, 422)
    assert.equal((await post({}, 'a'.repeat(800))).status, 413)
    const preflight = await fetch(path, { method: 'OPTIONS', headers: { ...headers, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'lkchats://app')
    for (let i = 0; i < 2; i++) {
      const result = await post()
      assert.equal(result.status, 200)
      assert.equal(result.headers.get('content-type'), 'audio/wav')
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), pcm)
    }
    assert.deepEqual(calls, [['supertonic', 'F2', phrase]])
  } finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) }
})

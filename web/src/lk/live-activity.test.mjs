import test from 'node:test'
import assert from 'node:assert/strict'
import { hasNewLkActivity, splitLkActivity, lkOutputPreview, lkExitCode, lkTurnStop } from './live-activity.ts'

const p = (id, type, extra = {}) => ({ id, type, ...extra })
const row = (id, ...parts) => ({ info: { id, role: 'assistant' }, parts })

test('new activity follows changed tail contents, not identical refreshes or older pages', () => {
  const thought = p('t', 'reasoning', { text: 'Checking…' })
  const tool = p('c', 'tool', { state: { status: 'running' } })
  const final = p('a', 'text', { text: 'Done.' })
  assert.ok(!hasNewLkActivity(row('one', thought, tool), row('one', { ...thought }, { ...tool })))
  assert.ok(hasNewLkActivity(row('one', thought, tool), row('one', thought, p('c', 'tool', { state: { status: 'running', output: 'new' } }))))
  assert.ok(hasNewLkActivity(row('one', thought, tool), row('one', thought, tool, final)))
  assert.ok(hasNewLkActivity(row('one', thought), row('two', final)))
  assert.ok(!hasNewLkActivity(row('one', thought), undefined))
})

test('reasoning and individual tools stay in order, and all prose remains content', () => {
  const parts = [p('t','reasoning'),p('n','text'),p('c','tool'),p('d','tool'),p('a','text'),p('b','text')]
  assert.deepEqual(splitLkActivity(parts).map(({kind,parts}) => [kind,parts.map(x=>x.id)]), [
    ['reasoning',['t']],['content',['n']],['tool',['c']],['tool',['d']],['content',['a','b']]
  ])
})

test('a bridge-truncated output keeps the first 1 KB without cutting a multibyte character', () => {
  assert.equal(lkOutputPreview('📞'.repeat(300)), '📞'.repeat(256))
  assert.equal(lkOutputPreview('output'), 'output')
})

test('exit code uses evidence, not the tool completion status', () => {
  assert.equal(lkExitCode({ exitCode: 0 }, ''), 0)
  assert.equal(lkExitCode(undefined, 'first\nProcess exited with code 7\n'), 7)
  assert.equal(lkExitCode(undefined, 'success'), undefined)
})

test('a stopped or silent settled turn reports only known reasons and never hides a normal answer', () => {
  const prose = p('n', 'text', { text: 'Next I will check…' })
  const tool = p('t', 'tool')
  const final = p('a', 'text', { text: 'Here is the result.' })
  assert.deepEqual(lkTurnStop('cancelled', [], [], false, true), { reason: 'cancelled' })
  assert.deepEqual(lkTurnStop('completed', [{ info: { stopReason: 'max_tokens' }, parts: [prose] }], [prose], false, true), { reason: 'output limit reached' })
  assert.deepEqual(lkTurnStop('completed', [{ info: { finish: 'refusal' }, parts: [prose] }], [prose], false, true), { reason: 'model refused' })
  assert.deepEqual(lkTurnStop('completed', [], [prose, tool], false, true), { reason: 'no final answer' })
  assert.deepEqual(lkTurnStop('completed', [], [], true, true), { reason: 'error' })
  assert.equal(lkTurnStop('completed', [], [prose, tool, final], false, true), undefined)
  assert.equal(lkTurnStop('completed', [], [], false, false), undefined)
  assert.equal(lkTurnStop('running', [], [tool], false, true), undefined)
})

test('a bridge settlement is authoritative, with no Continue on a normal empty completion', () => {
  assert.deepEqual(lkTurnStop('completed', [], [], false, true, { stopReason: 'end_turn' }), { reason: 'Finished without a message', normalEnd: true })
  assert.equal(lkTurnStop('completed', [], [p('t','text',{text:'Visible prose'})], false, true, { stopReason: 'end_turn' }), undefined)
  assert.deepEqual(lkTurnStop('completed', [], [], false, true, { stopReason: 'refusal' }), { reason: 'model refused' })
  assert.deepEqual(lkTurnStop('completed', [], [], false, true, { stopReason: 'max_tokens' }), { reason: 'output limit reached' })
  assert.deepEqual(lkTurnStop('completed', [], [], false, true, { errorMessage: 'Offline' }), { reason: 'error', error: 'Offline' })
})

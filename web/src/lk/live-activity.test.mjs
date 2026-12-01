import test from 'node:test'
import assert from 'node:assert/strict'
import { latestLkBlock, splitLkActivity, lkOutputPreview, lkExitCode } from './live-activity.ts'

const p = (id, type, extra = {}) => ({ id, type, ...extra })
const row = (id, runId, ...parts) => ({ info: { id, role: 'assistant' }, taskdesk: { runId }, parts })

test('only the newest visible block in the running turn is eligible to auto-open', () => {
  const thought = p('t', 'reasoning', { text: 'Checking…' })
  const tool = p('c', 'tool', { state: { status: 'running' } })
  const final = p('a', 'text', { text: 'Done.' })
  const marker = p('z', 'step-finish')
  assert.deepEqual(latestLkBlock([row('earlier','r',thought),row('new','r',tool,marker),row('other','s',final)], 'r'), { message: 'new', part: 'c' })
  assert.deepEqual(latestLkBlock([row('one','r',thought,tool,final)], 'r'), { message: 'one', part: 'a' })
  assert.equal(latestLkBlock([row('one','r',thought)], undefined), undefined)
})

test('reasoning, individual tools and prior narration stay in order; final text stays together', () => {
  const parts = [p('t','reasoning'),p('n','text'),p('c','tool'),p('d','tool'),p('a','text'),p('b','text')]
  assert.deepEqual(splitLkActivity(parts).map(({kind,parts}) => [kind,parts.map(x=>x.id)]), [
    ['reasoning',['t']],['note',['n']],['tool',['c']],['tool',['d']],['content',['a','b']]
  ])
})

test('live output keeps 200 newest lines, but truncation keeps the first 1 KB and full-output link', () => {
  const output = Array.from({length:250}, (_, n) => `line ${n+1}`).join('\n')+'\n'
  assert.equal(lkOutputPreview(output, true, false).split('\n')[1], 'line 51')
  assert.equal(lkOutputPreview(output, true, false).trimEnd().split('\n').at(-1), 'line 250')
  assert.equal(lkOutputPreview('📞'.repeat(300), true, true), '📞'.repeat(256))
  assert.equal(lkOutputPreview(output, false, false), output)
})

test('exit code uses evidence, not the tool completion status', () => {
  assert.equal(lkExitCode({ exitCode: 0 }, ''), 0)
  assert.equal(lkExitCode(undefined, 'first\nProcess exited with code 7\n'), 7)
  assert.equal(lkExitCode(undefined, 'success'), undefined)
})

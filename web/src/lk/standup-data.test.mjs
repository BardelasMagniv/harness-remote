import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarizeStandup } from './standup-data.ts'

const msg = (role, created, parts, extra = {}) => ({ info: { id: `turn-${created}`, role, time: { created }, ...extra }, parts })
const text = (text) => ({ type: 'text', text })
const tool = (tool, input, status = 'completed', kind) => ({type:'tool', tool, kind, state:{input,status}})
const window = { today: 10, until: 50 }

test('working status reports the latest meaningful step without exposing tool arguments', () => {
  const row = summarizeStandup([msg('user', 11, [text('secret')]), msg('assistant', 12, [tool('Read task notes', { command: 'cat PRIVATE_PATH' }, 'completed', 'execute'), tool('task', {tasks: [{task:'a'},{task:'b'}]}), tool('Read the latest log', {}, 'running', 'read')])], {working:true}, window)
  assert.equal(row.state,'working')
  assert.equal(row.caption,'Reading project material.')
  assert.equal(row.helpers,2)
  assert.equal(row.doneToday,false)
  assert.equal(row.token,'turn-11')
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE_PATH|secret/)
})

test('a raised hand wins over running; a prior turn may still count as done', () => {
  const row = summarizeStandup([msg('user',11,[text('first')]), msg('assistant',12,[text('a completed reply')]), msg('user',13,[text('second')]), msg('assistant',14,[tool('ask',{},'running')])], {working:true,attention:true}, window)
  assert.equal(row.state,'blocked')
  assert.equal(row.caption,'Waiting for your answer or permission.')
  assert.equal(row.doneToday,true)
  assert.equal(row.helpers,0)
})

test('an idle text ending is done without an ACP completed timestamp, but interruption is not', () => {
  const messages=[msg('user',11,[text('first')]), msg('assistant',12,[tool('git', {command:'git status'},'completed','execute'),text('a reply')])]
  assert.equal(summarizeStandup(messages, {}, window).doneToday,true)
  const interrupted=[messages[0], {...messages[1],info:{...messages[1].info,interrupted:true}}]
  assert.equal(summarizeStandup(interrupted, {}, window).doneToday,false)
})

test('event replay keeps tool starts and completions, and Gantt never guesses durations', () => {
  const recorded = { ...tool('Patch', {}, 'completed', 'edit'), state: { status: 'completed', time: { start: 14, end: 20 }, output: '--- a/f.txt\n+++ b/f.txt\n@@ -1 +1 @@\n-old\n+new' } }
  const untimed = tool('fetch', {}, 'completed', 'fetch')
  const row = summarizeStandup([msg('user', 11, [text('private prompt')]), msg('assistant', 13, [recorded, untimed, text('private reply')], { time: { created: 13, completed: 24 } })], {}, { ...window, since: 12 })
  assert.deepEqual(row.events.map(({ at, label }) => [at, label]), [[13, 'Looked up information'], [14, 'Making a change'], [20, 'Made a change'], [24, 'Posted a reply']])
  assert.deepEqual(row.spans.map(({ start, end }) => [start, end]), [[14, 20]])
  assert.match(row.events[2].screen, /\+new/)
  assert.equal(row.events[2].diff, true)
  assert.doesNotMatch(JSON.stringify(row), /private prompt|private reply/)
})

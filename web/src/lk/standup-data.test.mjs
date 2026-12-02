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

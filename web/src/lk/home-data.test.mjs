import assert from 'node:assert/strict'
import test from 'node:test'
import { homeActivity, recentHomeChats } from './home-data.ts'

const message = (id, role, parts = [], extra = {}) => ({ info: { id, role, time: { created: 100 }, ...extra }, parts })

test('working time, step and stop token come from the delivered turn, not a queued prompt or old tool', () => {
  const transcript = [
    message('old-user', 'user'),
    message('old-agent', 'assistant', [{ type:'tool', state:{ title:'Old work' } }]),
    message('current-user', 'user', [], {time:{created:1_600}}),
    message('current-agent', 'assistant', [{ type:'reasoning', text:'Planning' },{ type:'tool', state:{ title:'Checking the worker logs' } }]),
    message('pending-user', 'user', [], {queued:true})
  ]
  assert.deepEqual(homeActivity(transcript,true), { step:'Checking the worker logs',startedAt:1600,operationToken:'current-user',outcome:undefined })
})

test('recent outcomes distinguish a stopped reply, a real failure and a finished answer', () => {
  const prompt = message('prompt', 'user')
  const before = message('initial', 'assistant', [{type:'text',text:'Not from this turn'}])
  assert.equal(homeActivity([before,prompt],false).outcome,undefined)
  assert.equal(homeActivity([prompt,message('answer','assistant',[{type:'text',text:'Done'}])],false).outcome,'finished')
  assert.equal(homeActivity([prompt,message('answer','assistant',[],{interrupted:true})],false).outcome,'stopped')
  assert.equal(homeActivity([prompt,message('answer','assistant',[],{error:{message:'credential unavailable'}})],false).outcome,'error')
  assert.equal(homeActivity([prompt,message('answer','assistant',[],{error:{name:'AbortError',message:'aborted by user'}})],false).outcome,'stopped')
})

test('shows only the eight latest previously used chats', () => {
  const all = Array.from({length:12},(_,index)=>({key:String(index),updatedAt:index}))
  assert.deepEqual(recentHomeChats(all).map(({key})=>key),['11','10','9','8','7','6','5','4'])
})

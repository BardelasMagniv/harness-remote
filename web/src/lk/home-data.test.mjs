import assert from 'node:assert/strict'
import test from 'node:test'
import { homeActivity, recentHomeChats } from './home-data.ts'
import { actOnCompanyResource, parseCompanyLive, readCompanyLive } from './company-operations.ts'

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

test('Company live projection validates resource IDs and retains the actual step, title and start', () => {
  const run={runId:'run-1',agentId:'eng',agentName:'Engineering',issueKey:'LK-7',issueTitle:'Check deployment',startedAt:'2026-12-01T18:00:00Z',status:'running',summary:'Reading logs',secret:'discard'}
  const agent={id:'eng',name:'Engineering',status:'running',secret:'discard'}
  assert.deepEqual(parseCompanyLive({runs:[run,{...run,runId:'../wrong'}],agents:[agent]}),{
    runs:[{runId:'run-1',agentId:'eng',agentName:'Engineering',issueKey:'LK-7',title:'Check deployment',startedAt:Date.parse(run.startedAt),status:'running',step:'Reading logs'}],
    agents:[{id:'eng',name:'Engineering',status:'running'}]
  })
})

test('only the exact Company mutations carry the action header and report confirmed success', async (t) => {
  const fetch = t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true}))
  for (const action of ['approve','reject','cancel']) await actOnCompanyResource('id-1',action)
  assert.deepEqual(fetch.mock.calls.map((call)=>new URL(call.arguments[0]).pathname),['/lk/approvals/id-1/approve','/lk/approvals/id-1/reject','/lk/runs/id-1/cancel'])
  assert.ok(fetch.mock.calls.every((call)=>call.arguments[1].headers['X-LK-Action']==='1' && call.arguments[1].redirect==='error' && call.arguments[1].credentials==='omit'))
  await assert.rejects(actOnCompanyResource('../bad','approve'),/Invalid Company item/)
  assert.equal(fetch.mock.callCount(),3)
  fetch.mock.mockImplementation(async()=>Response.json({ok:false}))
  await assert.rejects(actOnCompanyResource('id-1','approve'),/did not confirm/)
  fetch.mock.mockImplementation(async()=>new Response('',{status:404}))
  assert.equal(await readCompanyLive(new AbortController().signal),null)
  await assert.rejects(actOnCompanyResource('id-1','approve'),/Open it in Company/)
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { homeActivity, recentHomeChats } from './home-data.ts'
import * as companyOps from './company-operations.ts'

const { actOnCompanyResource, parseCompanyLive, readCompanyLive } = companyOps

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
  const run={runId:'run-1',agentId:'eng',agentName:'Engineering',issueKey:'LEA-7',issueTitle:'Check deployment',goalNumber:8,startedAt:'2026-12-01T18:00:00Z',status:'running',summary:'Reading logs',secret:'discard'}
  const agent={id:'eng',name:'Engineering',status:'running',secret:'discard'}
  const task = { issueKey:'LEA-7', issueTitle:'Check deployment', goalNumber:8 }
  const alert = { id:'watchdog:4', at:run.startedAt, text:'<b>CEO alert</b>' }
  const ceo = { sessionId:'omp-session-1', alerts:[alert] }
  assert.deepEqual(parseCompanyLive({runs:[run,{...run,runId:'../wrong'}],agents:[agent],tasks:[task],ceo}),{
    runs:[{runId:'run-1',agentId:'eng',agentName:'Engineering',issueKey:'LEA-7',title:'Check deployment',goalNumber:8,startedAt:Date.parse(run.startedAt),createdAt:undefined,status:'running',step:'Reading logs'}],
    agents:[{id:'eng',name:'Engineering',status:'running'}],
    tasks:[task],
    ceo:{sessionId:ceo.sessionId, alerts:[{...alert, at:Date.parse(alert.at)}]}
  })
})

test('Working now extracts a native LEA task without changing the native chat route', () => {
  const { nativeCompanyTask } = companyOps
  const task = { issueKey:'LEA-7', issueTitle:'Check deployment', goalNumber:8 }
  assert.deepEqual(nativeCompanyTask('Eng · LEA-7 · Old title · details', [task]), { department:'Eng', ...task })
  assert.deepEqual(nativeCompanyTask('Eng · LEA-7 · Old title · details'), { department:'Eng', issueKey:'LEA-7', issueTitle:'Old title · details' })
  assert.equal(nativeCompanyTask('Personal plan LEA-7', [task]), null)
  assert.equal(parseCompanyLive({ runs:[], agents:[], ceo:{ sessionId:'../old-ceo', alerts:[] } }).ceo.sessionId, null)
})

test('CEO routing recognizes the old action but accepts only the paired primary ax42 bridge', () => {
  const { isCompanyCeo, isPrimaryCeoBridge } = companyOps
  assert.equal(isCompanyCeo({ agentRef:'former-agent-id', role:'ceo' }), true)
  assert.equal(isCompanyCeo({ agentRef:'former-agent-id', title:'Chat with CEO' }), true)
  assert.equal(isCompanyCeo({ agentRef:'support', name:'Support' }), false)
  for (const host of ['ax42', 'HTTP://AX42.TAIL833B45.TS.NET/', '100.113.127.95']) assert.equal(isPrimaryCeoBridge({ host, port:4900 }), true)
  assert.equal(isPrimaryCeoBridge({ host:'ax42', port:4901 }), false)
  assert.equal(isPrimaryCeoBridge({ host:'pc', port:4900 }), false)
  assert.equal(isPrimaryCeoBridge({ host:'ax42.tail833b45.ts.net.wrong.test', port:4900 }), false)
})

const runId = '11223344-aabb-4cdd-8eff-001122334455'
const newerId = '11223344-aabb-4cdd-8eff-001122334456'
const run = { runId, agentId:'eng', agentName:'Engineering', issueKey:'LEA-7', issueTitle:'Check deployment', goalNumber:8,
  status:'succeeded', startedAt:'2026-12-01T18:00:00Z', createdAt:'2026-12-01T17:59:00Z' }

test('Paperclip history groups and sorts overlapping pages without duplicate or cross-agent runs', () => {
  const { parseCompanyRunsPage, mergeCompanyRunGroups, companyRunTitle } = companyOps
  const group = { agentId:'eng', agentName:'Engineering', runs:[run] }
  const first = parseCompanyRunsPage({ groups:[group], next:'token+/=?', historyLimited:true })
  assert.equal(first.next, 'token+/=?')
  assert.equal(first.historyLimited, true)
  const newer = { ...run, runId:newerId, createdAt:'2026-12-01T19:00:00Z' }
  const second = parseCompanyRunsPage({ groups:[{...group, runs:[newer, run, {...newer, agentId:'support'}, {...newer, runId:'../wrong'}]}], next:null })
  assert.equal(second.historyLimited, false)
  const merged = mergeCompanyRunGroups(first.groups, second.groups)
  assert.deepEqual(merged[0].runs.map(({runId})=>runId), [newerId, runId])
  assert.equal(companyRunTitle(merged[0].runs[0]), 'LEA-7 · Check deployment · Goal 8')
})

test('Paperclip transcript uses an exact UUID route and keeps only ordered plain text', async (t) => {
  const { readCompanyRuns, readCompanyRunTranscript } = companyOps
  const payload = {run,messages:[
    {role:'user',text:'<a href="https://wrong.test">literal</a>',action:'approve'},
    {role:'tool',text:'not a visible message'},
    {role:'assistant',text:'first\nsecond',url:'https://wrong.test'},
    {role:'system',text:'last'}
  ], available:true, truncated:true}
  const fetch = t.mock.method(globalThis,'fetch',async()=>Response.json(payload))
  const signal = new AbortController().signal
  const actual = await readCompanyRunTranscript(runId, signal)
  assert.deepEqual(actual.messages, [
    {role:'user',text:payload.messages[0].text}, {role:'assistant',text:'first\nsecond'}, {role:'system',text:'last'}
  ])
  assert.equal(actual.truncated, true)
  await assert.rejects(readCompanyRunTranscript(newerId, signal), /unavailable/i)
  const unavailable = { ...payload, available:false }
  fetch.mock.mockImplementationOnce(async()=>Response.json(unavailable))
  assert.deepEqual((await readCompanyRunTranscript(runId, signal)).messages, [])
  await assert.rejects(readCompanyRunTranscript('../wrong', signal), /invalid/i)
  fetch.mock.mockImplementationOnce(async()=>Response.json({groups:[],next:null}))
  await readCompanyRuns('token+/=?', signal)
  assert.deepEqual(fetch.mock.calls.map(({arguments:[url]})=>new URL(url).pathname), [
    `/lk/runs/${runId}/transcript`, `/lk/runs/${newerId}/transcript`, `/lk/runs/${runId}/transcript`, '/lk/runs'
  ])
  assert.equal(new URL(fetch.mock.calls[3].arguments[0]).searchParams.get('before'), 'token+/=?')
  assert.ok(fetch.mock.calls.every(({arguments:[url, options]})=>new URL(url).port==='8445'
    && options.credentials==='omit' && options.redirect==='error' && !options.headers && options.method==='GET'))
})

test('the Paperclip transcript renders text directly with no links or action UI', () => {
  const source = readFileSync(new URL('./company-run-browser.tsx', import.meta.url), 'utf8')
  assert.match(source, /<p className="lk-run-text" dir="auto">\{message\.text\}<\/p>/)
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|<a\s|<iframe\b|<form\b|<textarea\b|actOnCompanyResource/)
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

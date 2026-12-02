import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, type MessagePage } from '../src/api'
import { LkChatShell } from '../src/lk/chat-shell'
import type { HomeChat, HomeMachine } from '../src/lk/home-data'
import { LkStandup } from '../src/lk/standup-panel'
import type { NativeSessionSurfaceTarget } from '../src/native-session-discovery'
import type { ServerConfig } from '../src/types'
import '../src/styles.css'
import '../src/lk/lk-theme.css'
import '../src/lk/lk-chats.css'

// The slow tail is intentionally unresolved: one daemon must not hold another seat or the room.
const requests: string[] = []
const original = api.loadMessagePage
api.loadMessagePage = (async (_config, sessionID) => {
  requests.push(sessionID)
  if (sessionID === 'slow') return new Promise<MessagePage>(() => {})
  const now = new Date()
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0)
  const created = Math.max(now.getTime() - 1_000, midnight.getTime())
  return { hasMore: false, messages: [{ info: { id: 'reply', role: 'assistant', sessionID, time: { created } }, parts: [{ id: 'text', type: 'text', text: 'Finished the review' }] }] }
}) satisfies typeof original

const config = { backend: 'omp' } as ServerConfig
const online: HomeMachine = { key: 'pc', state: 'online', lane: 'main', name: 'PC', config }
const slow: HomeMachine = { key: 'server', state: 'loading', lane: 'main', name: 'Server', config }
const chats: HomeChat[] = ['fast', 'slow'].map((key) => ({ key, connectionKey: key === 'fast' ? 'pc' : 'server', title: key === 'fast' ? 'Fast seat' : 'Slow seat', subtitle: 'Test', updatedAt: Date.now() - 100, working: key === 'slow', open() {}, target: { config, sessionID: key } as NativeSessionSurfaceTarget }))
const layout = new URLSearchParams(location.search).has('layout')
const longTitles = chats.map((chat) => chat.key === 'slow' ? {
  ...chat, title: 'CTO · job-6564a3f78a5d · Deployment · Verify PR #2688 exact head before publishing the release',
  subtitle: 'job-6564a3f78a5d · Server', tag: 'CTO',
  target: { ...chat.target!, model: { providerID: 'anthropic', modelID: 'claude-opus-5-5' } },
} : {
  ...chat, title: 'תכנון · בדיקת הגרסה לפני השליחה ובדיקות נוספות כדי לוודא שהכול מוכן',
})

function Fixture() {
  if (layout) return <div className="lk-app"><LkChatShell tab="standup" onTabChange={() => {}} chatOpen={false} list={null} chat={null} onOpenSettings={() => {}} home={{
    machines: [online, { ...slow, state: 'online' }], chats: longTitles, loading: false, requests: [],
  }} /></div>
  return <StartupFixture />
}

function StartupFixture() {
  const [stage, setStage] = useState(0)
  const [hidden, setHidden] = useState(location.search.includes('hidden'))
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  const machines = stage === 0 ? [slow] : [online, stage === 1 ? slow : { ...slow, state: 'online' as const }]
  return <>
    <button id="discovery" onClick={() => setStage(stage + 1)}>Next discovery phase</button>
    <button id="visible" onClick={() => { setHidden(false); setTimeout(() => document.dispatchEvent(new Event('visibilitychange')), 0) }}>Reveal window</button>
    <LkStandup home={{ machines, chats: stage === 0 ? [] : stage === 1 ? chats.slice(0, 1) : chats, loading: true, requests: [] }} openNeedsYou={() => {}} />
  </>
}
Object.defineProperty(window, 'standupRequests', { get: () => requests.slice() })
if (layout) {
  document.documentElement.dataset.lkApp = ''
  document.documentElement.dataset.theme = 'dark'
}
createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>)

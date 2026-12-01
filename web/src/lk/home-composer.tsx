import { useRef, useState } from 'react'
import { ChevronDownIcon, SparkIcon } from '../Icons'
import type { LkMachineChoice, LkProjectChoice } from './chat-list-view'
import { LkSheet } from './chat-shell'

const ROUTE_STORAGE = 'lk-chats.compose-route.v1'
export type LkComposeRoute = { machineId: string; machine: string; agentId: string; agent: string; backend: string; projectId: string; project: string; path: string }
type Options = { machines: LkMachineChoice[]; projectsFor: (machineId: string, agentId: string) => LkProjectChoice[] }

export function lkComposeRoutes({ machines, projectsFor }: Options): LkComposeRoute[] {
  return machines.flatMap((machine) => machine.agents.flatMap((agent) => projectsFor(machine.id, agent.id).map((project) => ({
    machineId: machine.id, machine: machine.label, agentId: agent.id, agent: agent.label, backend: agent.backend,
    projectId: project.id, project: project.label, path: project.path
  }))))
}

export function rememberLkComposeRoute({ machineId, agentId, projectId }: Pick<LkComposeRoute, 'machineId' | 'agentId' | 'projectId'>) {
  try { localStorage.setItem(ROUTE_STORAGE, JSON.stringify([machineId, agentId, projectId])) } catch { /* Preferences are optional. */ }
}

function routeKey({ machineId, agentId, projectId }: LkComposeRoute) {
  return JSON.stringify([machineId, agentId, projectId])
}

function readRouteKey() {
  try { return localStorage.getItem(ROUTE_STORAGE) || '' } catch { return '' }
}

function defaultRoute(routes: readonly LkComposeRoute[]) {
  return routes.find(({ machine, backend }) => machine.toLowerCase() === 'server' && backend === 'omp')
    ?? routes.find(({ backend }) => backend === 'omp') ?? routes[0]
}

export function LkRouteSheet({ routes, initial, title, confirmLabel, onPick, onClose }: {
  routes: readonly LkComposeRoute[]; initial?: LkComposeRoute; title: string; confirmLabel: string
  onPick: (route: LkComposeRoute) => Promise<void> | void; onClose: () => void
}) {
  const [projectPath, setProjectPath] = useState(initial?.path ?? '')
  const [machineId, setMachineId] = useState(initial?.machineId ?? '')
  const [agentId, setAgentId] = useState(initial?.agentId ?? '')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const needle = query.trim().toLowerCase()
  const byPath = new Map<string, LkComposeRoute>()
  for (const route of routes) if (!byPath.has(route.path) && `${route.project} ${route.path}`.toLowerCase().includes(needle)) byPath.set(route.path, route)
  const matching = routes.filter((route) => route.path === projectPath)
  const machine = matching.find((route) => route.machineId === machineId) ?? defaultRoute(matching)
  const local = matching.filter((route) => route.machineId === machine?.machineId)
  const selected = local.find((route) => route.agentId === agentId) ?? defaultRoute(local)
  const machines = new Map(matching.map((route) => [route.machineId, route.machine]))
  const assistants = new Map(local.map((route) => [route.agentId, route.agent]))
  return <LkSheet title={title} onClose={onClose} busy={busy}>
    <form className="lk-create" onSubmit={async (event) => {
      event.preventDefault()
      if (!selected || busy) return
      setBusy(true); setError('')
      try { await onPick(selected); rememberLkComposeRoute(selected); onClose() }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
      finally { setBusy(false) }
    }}>
      <label>Project<input type="search" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects…" aria-label="Search projects" /></label>
      <div className="lk-projects" role="group" aria-label="Recent projects">
        {byPath.size ? [...byPath.values()].slice(0, 12).map(({path, project}) => <button key={path} type="button" aria-pressed={path === projectPath} disabled={busy} onClick={() => {setProjectPath(path); setMachineId(''); setAgentId('')}}><strong>{project}</strong><small>{path}</small></button>) : <span>{needle ? 'No matching projects' : 'No projects available on connected machines'}</span>}
      </div>
      <label>Machine<select value={machine?.machineId ?? ''} disabled={busy || !machine} onChange={(event) => { setMachineId(event.target.value); setAgentId('') }}>
        {!machine ? <option value="">Choose a project first</option> : null}{[...machines].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Assistant<select value={selected?.agentId ?? ''} disabled={busy || !selected} onChange={(event) => setAgentId(event.target.value)}>
        {!selected ? <option value="">Choose a project first</option> : null}{[...assistants].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      {error ? <p role="alert" className="lk-inline-error">{error}</p> : null}
      <button type="submit" className="lk-primary" disabled={busy || !selected}>{busy ? 'Opening chat…' : confirmLabel}</button>
    </form>
  </LkSheet>
}

export function LkAskComposer({ routes, onSend, loading }: {
  routes: readonly LkComposeRoute[]; onSend: (route: LkComposeRoute, text: string) => Promise<void>; loading: boolean
}) {
  const [saved, setSaved] = useState(readRouteKey)
  const [draft, setDraft] = useState('')
  const [selecting, setSelecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const route = saved ? routes.find((choice) => routeKey(choice) === saved) : defaultRoute(routes)
  async function submit() {
    if (submitting.current || !route || !draft.trim()) return
    submitting.current = true; setBusy(true); setError('')
    try {
      rememberLkComposeRoute(route)
      await onSend(route, draft.trim())
      setDraft('')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { submitting.current = false; setBusy(false) }
  }
  return <>
    <form className="lk-ops-composer" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <label className="lk-ops-query"><SparkIcon size={19} /><textarea dir="auto" rows={1} placeholder="Ask an agent…" aria-label="Ask an agent" value={draft} disabled={busy} onChange={(event) => setDraft(event.target.value)} /></label>
      <div className="lk-ops-composer-buttons">
        <button type="button" className="lk-secondary lk-ops-route" disabled={busy} aria-haspopup="dialog" onClick={() => setSelecting(true)}>
          <span>{route ? <><bdi>{route.project}</bdi> · <bdi>{route.machine}</bdi></> : loading ? 'Checking projects…' : 'Choose project and machine'}</span><ChevronDownIcon size={14} /></button>
        <button type="submit" className="lk-primary" disabled={busy || !route || !draft.trim()}>{busy ? 'Sending…' : 'Send'}</button>
      </div>
      {route ? <p className="lk-ops-hint">{route.agent}</p> : !loading ? <p className="lk-ops-hint">{saved ? 'Your last destination is unavailable. Choose another route.' : 'Choose a project on a connected machine to get started.'}</p> : null}
      {error ? <p role="alert" className="lk-inline-error">{error}</p> : null}
    </form>
    {selecting ? <LkRouteSheet routes={routes} initial={route} title="Choose a route" confirmLabel="Use this route" onClose={() => setSelecting(false)} onPick={(selected) => setSaved(routeKey(selected))} /> : null}
  </>
}

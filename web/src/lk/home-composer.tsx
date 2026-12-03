import { useState } from "react"
import { LkSheet } from "./chat-shell"
import type { LkMachine } from "./machines"

export type LkComposeRoute = {
  machineId: string; machine: LkMachine | "Server · Timed"; agentId: string; agent: string; backend: string
  projectId: string; project: string; path: string
}

export function LkRouteSheet({ routes, onPick, onClose }: {
  routes: readonly LkComposeRoute[]; onPick: (route: LkComposeRoute) => Promise<void>; onClose: () => void
}) {
  const [projectKey, setProjectKey] = useState("")
  const [machine, setMachine] = useState<LkComposeRoute["machine"] | "">("")
  const [provider, setProvider] = useState("")
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const needle = query.trim().toLowerCase()
  // A catalog doesn't have a cross-host project ID. Merge matching display names only when
  // each machine has one unambiguous path, and always show the actual destination before opening.
  const paths = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const { project, machine, path } of routes) {
    const cloud = `${project.toLowerCase()}\u0000${machine}`
    const known = paths.get(cloud)
    if (known && known !== path) ambiguous.add(project.toLowerCase())
    else paths.set(cloud, path)
  }
  const groupKey = ({ project, path }: LkComposeRoute) => ambiguous.has(project.toLowerCase()) ? `${project}\u0000${path}` : project.toLowerCase()
  const projects = new Map<string, LkComposeRoute>()
  for (const route of routes) {
    const key = groupKey(route)
    if (!projects.has(key) && `${route.project} ${route.path}`.toLowerCase().includes(needle)) projects.set(key, route)
  }
  const matching = routes.filter((route) => groupKey(route) === projectKey)
  const machines = [...new Set(matching.map((route) => route.machine))].sort()
  const local = matching.filter((route) => route.machine === machine)
  const providers = new Map<string, LkComposeRoute>()
  for (const route of local) if (!providers.has(route.agent)) providers.set(route.agent, route)
  const selected = providers.get(provider) ?? local.find((route) => route.backend === "omp") ?? local[0]
  return <LkSheet title="New session" onClose={onClose} busy={busy}>
    <form className="lk-create" onSubmit={async (event) => {
      event.preventDefault()
      if (!selected || busy) return
      setBusy(true); setError("")
      try { await onPick(selected); onClose() }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
      finally { setBusy(false) }
    }}>
      <label>Project<input type="search" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects…" aria-label="Search projects" /></label>
      <div className="lk-projects" role="group" aria-label="Projects">
        {projects.size ? [...projects].slice(0, 12).map(([key, { path, project }]) => <button key={key} type="button" aria-pressed={key === projectKey} disabled={busy} onClick={() => {
          setProjectKey(key); setMachine(""); setProvider(""); setError("")
        }}><strong dir="auto">{project}</strong>{ambiguous.has(project.toLowerCase()) ? <small dir="auto">{path}</small> : null}</button>) : <span>{needle ? "No matching projects" : "No projects available on connected machines"}</span>}
      </div>
      <label>Machine<select value={machine} disabled={busy || !machines.length} onChange={(event) => { setMachine(machines.find((name) => name === event.target.value) ?? ""); setProvider(""); setError("") }}>
        <option value="">{machines.length ? "Choose a machine" : "Choose a project first"}</option>{machines.map((name) => <option key={name} value={name}>{name === "Server" && machines.includes("Server · Timed") ? "Server · Main" : name}</option>)}
      </select></label>
      {machines.includes("Server · Timed") ? <small className="lk-ops-hint">Main = full admin; Timed = asks you for admin.</small> : null}
      <label>Provider<select value={selected?.agent ?? ""} disabled={busy || !selected} onChange={(event) => { setProvider(event.target.value); setError("") }}>
        {!selected ? <option value="">Choose a machine first</option> : null}{[...providers.keys()].map((label) => <option key={label}>{label}</option>)}
      </select></label>
      {selected ? <small className="lk-ops-hint"><bdi>{selected.path}</bdi></small> : null}
      {error ? <p role="alert" className="lk-inline-error">{error}</p> : null}
      <button type="submit" className="lk-primary" disabled={busy || !selected}>{busy ? "Opening session…" : "Open composer"}</button>
    </form>
  </LkSheet>
}

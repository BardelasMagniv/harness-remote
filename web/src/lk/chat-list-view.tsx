import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes } from "react"
import { CloseIcon, LoadingIcon, PinIcon, PlusIcon, SearchIcon } from "../Icons"
import type { BackendKind, MachineAgentHost } from "../types"
import { duplicateChatLabels, groupChats, withPromptTitle, type ChatStatus, type GroupedChat } from "./chat-list"
import { LkSheet } from "./chat-shell"
import { chatPinKey, splitChatSections } from "./chat-pins"
import type { CompanyChat, StandupSession } from "./unified"

export type LkChatRow = {
  routeKey: string
  sessionId: string
  backend: BackendKind
  machine: string
  machineId: string
  store?: string
  project: string
  agent: string
  title: string
  updatedAt: number
  status: ChatStatus
  attentionRequests?: string[]
  attached: boolean
  primary?: boolean
  neverUsed?: boolean
  disabled?: boolean
  open: (title: string) => void
  archive?: () => Promise<unknown>
}

export type LkChatGroup = GroupedChat<LkChatRow>
export type LkMachineChoice = { id: string; label: string; agents: MachineAgentHost[] }
export type LkProjectChoice = { id: string; label: string; path: string }
export type LkChatListOptions = {
  onSettings: () => void
  onRefresh: () => void
  onGroups: (groups: LkChatGroup[]) => void
  teamRequest: StandupSession | null
  onTeamError: (error: string) => void
  onCreated: () => void
  promptTitles: ReadonlyMap<string, string>
  companyChats: CompanyChat[]
  workingCompanyRefs: ReadonlySet<string>
  onOpenCompanyChat: (agentRef: string) => void
  pins: readonly string[]
  onTogglePin: (key: string) => void
  homeRequest: { action: "working" | "create" } | null
}
export type LkPendingRow = Pick<LkChatRow, "routeKey" | "sessionId" | "backend" | "machineId" | "machine" | "project" | "agent" | "title" | "disabled" | "open" | "attentionRequests">

type Props = LkChatListOptions & {
  rows: LkChatRow[]
  machineLabels: Array<{ id: string; label: string }>
  machines: LkMachineChoice[]
  projectsFor: (machineId: string, agentId: string) => LkProjectChoice[]
  onCreate: (machineId: string, projectId: string, agentId: string) => Promise<void>
  selectedKey?: string
  connecting: boolean
  error?: string
  olderError?: string
  hasOlder: boolean
  loadingOlder: boolean
  onLoadOlder: () => void
  onRetryOlder: () => void
}

const LAST_MACHINE = "lk-chats.last-machine.v1"
const statusLabel: Record<ChatStatus, string> = { needs: "Needs you", working: "Working", unread: "Unread reply", idle: "Idle", failed: "Failed" }

export function LkStatus({ status }: { status: ChatStatus }) {
  return <span className={`lk-status ${status}`} role="img" aria-label={statusLabel[status]} title={statusLabel[status]} />
}

function relativeTime(at: number, now: number): string {
  if (!at) return ""
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes === 0) return "now"
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d`
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(at)
}

function initialMachine(machines: LkMachineChoice[]): string {
  try {
    const saved = localStorage.getItem(LAST_MACHINE)
    if (saved && machines.some((machine) => machine.id === saved)) return saved
  } catch { /* Last-used preference is optional. */ }
  return machines.find((machine) => machine.label.toLowerCase() === "server")?.id ?? machines[0]?.id ?? ""
}

export function rememberLkMachine(machineId: string) {
  try { localStorage.setItem(LAST_MACHINE, machineId) } catch { /* Last-used preference is optional. */ }
}

export function LkChatList(props: Props) {
  const { rows, machineLabels, machines, selectedKey, connecting, error, olderError, hasOlder, loadingOlder, onGroups, onSettings, onRefresh, onRetryOlder, promptTitles, companyChats, workingCompanyRefs, onOpenCompanyChat } = props
  const [filter, setFilter] = useState("all")
  const [query, setQuery] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [pinMenu, setPinMenu] = useState<{ key: string; title: string } | null>(null)
  const press = useRef<{ timer: number; x: number; y: number }>()
  const suppressClick = useRef("")
  const [now, setNow] = useState(Date.now)
  const listRef = useRef<HTMLDivElement>(null)
  const olderRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const groups = useMemo(() => groupChats(rows).map((chat) => withPromptTitle(chat, promptTitles)), [rows, promptTitles])
  const machineId = machineLabels.find((machine) => `machine:${machine.id}` === filter)?.id
  const filteredGroups = useMemo(() => machineId
    ? groupChats(rows, machineId).map((chat) => withPromptTitle(chat, promptTitles))
    : groups, [machineId, groups, rows, promptTitles])
  const filterIsSearch = query !== null
  const needle = (query || "").trim().toLowerCase()
  const visible = filteredGroups.filter((chat) =>
    filter !== "company" &&
    (!chat.neverUsed || Boolean(needle)) &&
    (filter !== "needs" || chat.status === "needs") && (filter !== "working" || chat.status === "working") &&
    (!needle || [chat.title, chat.project, chat.agent, chat.sessionId, ...chat.accounts.map((account) => account.machine)].some((value) => value.toLowerCase().includes(needle))))
  const visibleCompany = machineId || filter === "needs" ? [] : companyChats.filter((chat) =>
    (filter !== "working" || workingCompanyRefs.has(chat.agentRef))
    && (!needle || `${chat.title} ${chat.agentName} company`.toLowerCase().includes(needle)))
  const { needs, pinned, recent } = splitChatSections(visible, visibleCompany, props.pins)
  const disambiguators = duplicateChatLabels(visible)
  const needsCount = groups.filter((chat) => !chat.neverUsed && chat.status === "needs").length
  const workingCount = groups.filter((chat) => !chat.neverUsed && chat.status === "working").length
    + companyChats.filter((chat) => workingCompanyRefs.has(chat.agentRef)).length
  const latest = useRef(props)
  latest.current = props
  const consumedTeamRequest = useRef<LkChatListOptions["teamRequest"]>(null)
  const chips = [["all", "All"], ["needs", `Needs you (${needsCount})`], ["working", `Working (${workingCount})`], ["company", "Company"],
    ...(machineLabels.length > 1 ? machineLabels.map((machine) => [`machine:${machine.id}`, machine.label]) : [])]

  useEffect(() => onGroups(groups), [groups, onGroups])
  useEffect(() => {
    if (props.homeRequest?.action === "working") { setFilter("working"); setQuery(null) }
    else if (props.homeRequest?.action === "create") setCreating(true)
  }, [props.homeRequest])
  function cancelPress() {
    if (!press.current) return
    window.clearTimeout(press.current.timer)
    press.current = undefined
  }
  useEffect(() => cancelPress, [])
  function rowActions(key: string, title: string, open: () => void): ButtonHTMLAttributes<HTMLButtonElement> {
    const menu = () => { cancelPress(); suppressClick.current = key; setPinMenu({ key, title }) }
    return {
      onPointerDown: (event) => {
        cancelPress()
        suppressClick.current = ""
        if (event.button !== 0) return
        press.current = { timer: window.setTimeout(menu, 520), x: event.clientX, y: event.clientY }
      },
      onPointerMove: (event) => {
        if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 9) cancelPress()
      },
      onPointerCancel: cancelPress,
      onPointerUp: cancelPress,
      onPointerLeave: cancelPress,
      onContextMenu: (event) => { event.preventDefault(); menu() },
      onClick: () => {
        if (suppressClick.current === key) { suppressClick.current = ""; return }
        open()
      }
    }
  }
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (filterIsSearch) searchRef.current?.focus()
  }, [filterIsSearch])
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0 }, [filter, needle])
  useEffect(() => {
    const sentinel = olderRef.current
    const root = listRef.current
    if (!sentinel || !root || !hasOlder || loadingOlder || olderError) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) latest.current.onLoadOlder()
    }, { root, rootMargin: "240px" })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasOlder, loadingOlder, olderError])

  const request = props.teamRequest
  useEffect(() => {
    if (!request || request === consumedTeamRequest.current) return
    const chat = groups.find((row) => row.backend === request.agent && row.sessionId === request.sessionId)
    if (chat && !chat.disabled) {
      consumedTeamRequest.current = request
      chat.open(chat.title)
    } else if (!connecting && !loadingOlder && hasOlder && !olderError) {
      latest.current.onLoadOlder()
    } else if (!connecting && !loadingOlder) {
      consumedTeamRequest.current = request
      latest.current.onTeamError("That chat is not available on your connected machines.")
    }
  }, [request, groups, connecting, hasOlder, loadingOlder, olderError])

  function section(label: string, chats: (LkChatGroup | CompanyChat)[]) {
    if (!chats.length) return null
    return <section className="lk-list-section" aria-label={label}>
      <h2>{label}</h2>
      {chats.map((chat) => {
        const key = chatPinKey(chat)
        const pin = props.pins.includes(key) ? <span className="lk-row-pin" aria-label="Pinned"><PinIcon pinned size={13} /></span> : null
        if ("agentRef" in chat) return <button type="button" className="lk-chat-row" key={key} {...rowActions(key, chat.title || chat.agentName, () => onOpenCompanyChat(chat.agentRef))}>
          <LkStatus status={workingCompanyRefs.has(chat.agentRef) ? "working" : chat.unread ? "unread" : "idle"} />
          <span className="lk-row-text"><strong>{pin}{chat.title || chat.agentName}</strong><small>Company · {chat.agentName}</small></span>
          <time>{relativeTime(chat.updatedAt, now)}</time>
        </button>
        const selected = chat.accounts.some((account) => account.routeKey === selectedKey)
        const context = [chat.project, chat.machine, chat.backend === "omp" ? "" : chat.agent].filter(Boolean).join(" · ")
        const disambiguator = disambiguators.get(chat.key)
        return <button type="button" className="lk-chat-row" key={key} disabled={chat.disabled} aria-current={selected ? "page" : undefined} {...rowActions(key, chat.title, () => chat.open(chat.title))}>
          <LkStatus status={chat.status} />
          <span className="lk-row-text"><strong>{pin}{chat.title}</strong><small><span>{context}</span>{disambiguator ? <span>{disambiguator}</span> : null}</small></span>
          <time dateTime={chat.updatedAt ? new Date(chat.updatedAt).toISOString() : undefined}>{relativeTime(chat.updatedAt, now)}</time>
        </button>
      })}
    </section>
  }

  return <>
    <header className="lk-list-header">
      <h1>Chats</h1>
      <button className="lk-icon" type="button" aria-label={filterIsSearch ? "Close search" : "Search chats"} aria-expanded={filterIsSearch} onClick={() => setQuery(filterIsSearch ? null : "")}>
        {filterIsSearch ? <CloseIcon size={20} /> : <SearchIcon size={20} />}
      </button>
    </header>
    {filterIsSearch ? <div className="lk-search"><input type="search" ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search chats…" aria-label="Search chats" onKeyDown={(event) => { if (event.key === "Escape") setQuery(null) }} /></div> : null}
    <div className="lk-chips" role="group" aria-label="Filter chats">
      {chips.map(([id, label]) => <button type="button" key={id} aria-pressed={filter === id || (!machineId && filter.startsWith("machine:") && id === "all")} onClick={() => setFilter(id)}>{label}</button>)}
    </div>
    <div className="lk-list-scroll" ref={listRef}>
      {error ? <p className="lk-inline-error" role="alert">{error}</p> : null}
      {section("Needs you", needs)}
      {section("Pinned", pinned)}
      {section("Recent", recent)}
      {!needs.length && !pinned.length && !recent.length ? <div className="lk-empty" role="status">
        {filter === "company" ? <strong>{needle ? "No matching company chats" : "No company chats to show"}</strong>
          : connecting || loadingOlder ? <><LoadingIcon size={20} /><strong>Loading chats…</strong></>
          : !machineLabels.length ? <><strong>Connect a machine to see your chats.</strong><button className="lk-secondary" type="button" onClick={onSettings}>Open Settings</button></>
          : !machines.length ? <><strong>No machines available</strong><button className="lk-secondary" type="button" onClick={onRefresh}>Retry</button></>
          : <><strong>{needle ? "No matching chats" : filter === "needs" ? "You’re all caught up" : filter === "working" ? "No chats are working" : "No chats yet"}</strong>
            {filter === "needs" && !needle ? <span>Questions and approvals will appear here.</span> : null}</>}
      </div> : null}
      <div ref={olderRef} className="lk-list-end">
        {olderError ? <button type="button" className="lk-secondary" onClick={onRetryOlder}>Retry loading older chats</button>
          : loadingOlder && visible.length ? <LoadingIcon size={18} /> : null}
      </div>
    </div>
    {machines.length ? <button className="lk-new" type="button" onClick={() => setCreating(true)}><PlusIcon size={18} /> New chat</button> : null}
    {creating ? <NewChatSheet machines={machines} projectsFor={props.projectsFor} onCreate={props.onCreate} onClose={() => setCreating(false)} /> : null}
    {pinMenu ? <LkSheet title={pinMenu.title} kind="menu" onClose={() => { suppressClick.current = ""; setPinMenu(null) }}>
      <div className="lk-chat-actions"><button type="button" onClick={() => { props.onTogglePin(pinMenu.key); suppressClick.current = ""; setPinMenu(null) }}>
        {props.pins.includes(pinMenu.key) ? "Unpin" : "Pin"}
      </button></div>
    </LkSheet> : null}
  </>
}

function NewChatSheet({ machines, projectsFor, onCreate, onClose }: Pick<Props, "machines" | "projectsFor" | "onCreate"> & { onClose: () => void }) {
  const [machineId, setMachineId] = useState("")
  const [agentId, setAgentId] = useState("")
  const [projectPath, setProjectPath] = useState("")
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const catalog = new Map<string, { project: LkProjectChoice; choices: Map<string, Map<string, LkProjectChoice>> }>()
  const preferred = initialMachine(machines)
  const ordered = [...machines].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))
  for (const machine of ordered) for (const agent of machine.agents) for (const project of projectsFor(machine.id, agent.id)) {
    let entry = catalog.get(project.path)
    if (!entry) { entry = { project, choices: new Map() }; catalog.set(project.path, entry) }
    let choice = entry.choices.get(machine.id)
    if (!choice) { choice = new Map(); entry.choices.set(machine.id, choice) }
    choice.set(agent.id, project)
  }
  const matching = [...catalog.values()].filter(({project}) => `${project.label} ${project.path}`.toLowerCase().includes(query.trim().toLowerCase()))
  const choice = catalog.get(projectPath)
  const eligibleMachines = choice ? ordered.filter(({id}) => choice.choices.has(id)) : []
  const machine = eligibleMachines.find((item) => item.id === machineId) ?? eligibleMachines[0]
  const projects = machine ? choice?.choices.get(machine.id) : undefined
  const eligibleAgents = machine?.agents.filter(({id}) => projects?.has(id)) ?? []
  const agent = eligibleAgents.find((item) => item.id === agentId) ?? eligibleAgents.find((item) => item.backend === "omp") ?? eligibleAgents[0]
  const project = agent ? projects?.get(agent.id) : undefined

  return <LkSheet title="New chat" onClose={onClose} busy={busy}>
    <form className="lk-create" onSubmit={async (event) => {
      event.preventDefault()
      if (!machine || !agent || !project || busy) return
      setBusy(true)
      setError("")
      try {
        await onCreate(machine.id, project.id, agent.id)
        onClose()
      } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
      finally { setBusy(false) }
    }}>
      <label>Project<input type="search" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects…" aria-label="Search projects" /></label>
      <div className="lk-projects" role="group" aria-label="Recent projects">
        {matching.length ? matching.slice(0, 8).map(({project: item}) => <button type="button" key={item.path} aria-pressed={item.path === projectPath} disabled={busy} onClick={() => { setProjectPath(item.path); setMachineId(""); setAgentId("") }}><strong>{item.label}</strong><small>{item.path}</small></button>) : <span>{query ? "No matching projects" : "No projects available on connected machines"}</span>}
      </div>
      <label>Machine<select value={machine?.id ?? ""} disabled={busy || !choice} onChange={(event) => { setMachineId(event.target.value); setAgentId("") }}>
        {!choice ? <option value="">Choose a project first</option> : null}
        {eligibleMachines.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Assistant<select value={agent?.id ?? ""} disabled={busy || !choice} onChange={(event) => setAgentId(event.target.value)}>
        {!choice ? <option value="">Choose a project first</option> : null}
        {eligibleAgents.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      {error ? <p className="lk-inline-error" role="alert">{error}</p> : null}
      <button className="lk-primary" type="submit" disabled={!project || !agent || busy}>{busy ? "Opening chat…" : "Start chat"}</button>
    </form>
  </LkSheet>
}

import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes } from "react"
import { ChatIcon, CloseIcon, LoadingIcon, PinIcon, PlusIcon, SearchIcon } from "../Icons"
import type { BackendKind, MachineAgentHost } from "../types"
import { duplicateChatLabels, groupChats, withPromptTitle, type ChatStatus, type GroupedChat } from "./chat-list"
import { LkSheet } from "./chat-shell"
import { chatPinKey, splitChatSections } from "./chat-pins"
import { LkRouteSheet, lkComposeRoutes } from "./home-composer"
import type { HomeAttention } from "./home-data"
import type { NativeSessionSurfaceTarget } from "../native-session-discovery"
import type { CompanyChat, StandupSession } from "./unified"
import { nativeCompanyTask } from "./company-operations"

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
  attention?: HomeAttention[]
  target?: NativeSessionSurfaceTarget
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
export type LkCeoAction = { open: () => void; opening: boolean; error: string }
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
  onOpenCompanyRuns: () => void
  ceo: LkCeoAction
  pins: readonly string[]
  onTogglePin: (key: string) => void
  homeComposerSlot: HTMLDivElement | null
}
export type LkPendingRow = Pick<LkChatRow, "routeKey" | "sessionId" | "backend" | "machineId" | "machine" | "project" | "agent" | "title" | "disabled" | "open" | "attention">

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
    (filter !== "company" || (chat.backend === "omp" && nativeCompanyTask(chat.title) !== null)) &&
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
    // Team's live stage and standup server evidence come from ax42, not the paired PC.
    const chat = groups.find((row) => row.backend === request.agent && row.sessionId === request.sessionId
      && /^(server|server-account2)$/i.test(row.machine.trim()))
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
      {props.ceo.error ? <p className="lk-inline-error" role="alert">{props.ceo.error}</p> : null}
      {filter === "company" && !needle ? <section className="lk-list-section" aria-label="Company shortcuts">
        <button className="lk-chat-row" type="button" disabled={props.ceo.opening} onClick={props.ceo.open}>
          <PinIcon pinned size={15} /><span className="lk-row-text"><strong>{props.ceo.opening ? "Opening CEO…" : "Chat with CEO"}</strong><small>Current native chat</small></span>
        </button>
        <button className="lk-chat-row" type="button" onClick={props.onOpenCompanyRuns}>
          <ChatIcon size={16} /><span className="lk-row-text"><strong>Paperclip runs</strong><small>Read-only agent transcripts</small></span>
        </button>
      </section> : null}
      {section("Needs you", needs)}
      {section("Pinned", pinned)}
      {section("Recent", recent)}
      {!needs.length && !pinned.length && !recent.length ? <div className="lk-empty" role="status">
        {filter === "company" ? <strong>{needle ? "No matching company chats" : "No other company chats to show"}</strong>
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
    {creating ? <LkRouteSheet routes={lkComposeRoutes(props)} title="New chat" confirmLabel="Start chat"
      onPick={({machineId, projectId, agentId}) => props.onCreate(machineId, projectId, agentId)} onClose={() => setCreating(false)} /> : null}
    {pinMenu ? <LkSheet title={pinMenu.title} kind="menu" onClose={() => { suppressClick.current = ""; setPinMenu(null) }}>
      <div className="lk-chat-actions"><button type="button" onClick={() => { props.onTogglePin(pinMenu.key); suppressClick.current = ""; setPinMenu(null) }}>
        {props.pins.includes(pinMenu.key) ? "Unpin" : "Pin"}
      </button></div>
    </LkSheet> : null}
  </>
}

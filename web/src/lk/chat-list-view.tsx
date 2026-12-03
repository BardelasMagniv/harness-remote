import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes } from "react"
import { CloseIcon, LoadingIcon, PinIcon, PlusIcon, SearchIcon } from "../Icons"
import type { BackendKind } from "../types"
import { duplicateChatLabels, groupChats, withPromptTitle, type ChatStatus, type GroupedChat } from "./chat-list"
import { LkSettingsButton, LkSheet } from "./chat-shell"
import { partitionPinned } from "./chat-pins"
import { LkRouteSheet, type LkComposeRoute } from "./home-composer"
import type { HomeAttention } from "./home-data"
import type { NativeSessionSurfaceTarget } from "../native-session-discovery"
import { LK_MACHINES, type LkMachine } from "./machines"

export type LkChatRow = {
  routeKey: string
  sessionId: string
  backend: BackendKind
  machine: LkMachine
  machineId: string
  tag?: string
  store?: string
  project: string
  agent: string
  title: string
  updatedAt: number
  status: ChatStatus
  working?: boolean
  attention?: HomeAttention[]
  openAttention?: () => void
  target?: NativeSessionSurfaceTarget
  attached: boolean
  primary?: boolean
  neverUsed?: boolean
  disabled?: boolean
  open: (title: string) => void
}

export type LkChatGroup = GroupedChat<LkChatRow>
export type LkChatListOptions = {
  onSettings: () => void
  onRefresh: () => void
  onGroups: (groups: LkChatGroup[]) => void
  onCreated: () => void
  promptTitles: ReadonlyMap<string, string>
  attentionVisible: boolean
  dashboardVisible: boolean
  onAttentionError: (error: string | undefined) => void
  onOwnerAlert?: () => void
  pins: readonly string[]
  onTogglePin: (key: string) => void
}
export type LkPendingRow = Pick<LkChatRow, "routeKey" | "sessionId" | "backend" | "machineId" | "project" | "agent" | "title" | "disabled" | "open" | "attention">

type Props = LkChatListOptions & {
  rows: LkChatRow[]
  paired: boolean
  routes: LkComposeRoute[]
  onCreate: (route: LkComposeRoute) => Promise<void>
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
  const { rows, paired, routes, selectedKey, connecting, error, olderError, hasOlder, loadingOlder, onGroups, onSettings, onRefresh, onRetryOlder, promptTitles } = props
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
  const filterIsSearch = query !== null
  const inTerminal = (chat: LkChatGroup) => chat.accounts.some(({ target }) =>
    target?.writeAccess === "collab" || target?.writeAccess === "terminal")
  const needle = (query || "").trim().toLowerCase()
  const visible = groups.filter((chat) =>
    (!chat.neverUsed || Boolean(needle) || props.pins.includes(chat.key)) &&
    (filter === "all" || filter === chat.machine || (filter === "working" && chat.accounts.some((account) => account.working))) &&
    (!needle || [chat.title, chat.project, chat.machine, chat.agent, chat.sessionId, chat.tag ?? ""].some((value) => value.toLowerCase().includes(needle))))
  const { pinned, recent } = partitionPinned(visible, props.pins)
  const disambiguators = duplicateChatLabels(visible)
  const latest = useRef(props)
  latest.current = props
  const chips = [["all", "All"], ["working", "Working"], ...LK_MACHINES.map((name) => [name, name])]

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

  function section(label: string, chats: LkChatGroup[]) {
    if (!chats.length) return null
    return <section className="lk-list-section" aria-label={label}>
      <h2>{label}</h2>
      {chats.map((chat) => {
        const key = chat.key
        const pin = props.pins.includes(key) ? <span className="lk-row-pin" aria-label="Pinned"><PinIcon pinned size={13} /></span> : null
        const selected = chat.accounts.some((account) => account.routeKey === selectedKey)
        const disambiguator = disambiguators.get(chat.key)
        return <button type="button" className="lk-chat-row" key={key} disabled={chat.disabled} aria-current={selected ? "page" : undefined} {...rowActions(key, chat.title, () => chat.open(chat.title))}>
          <LkStatus status={chat.status} />
          <span className="lk-row-text"><strong dir="auto">{pin}{chat.title}</strong><small className="lk-session-meta">
            {chat.project ? <><bdi className="lk-meta-project">{chat.project}</bdi><span aria-hidden="true">·</span></> : null}
            <span>{chat.machine}</span>
            {chat.tag ? <span className="lk-lane-tag">{chat.tag}</span> : null}
            {chat.backend !== "omp" ? <span className="lk-meta-provider" title={chat.agent}>· {chat.agent}</span> : null}
            {disambiguator ? <span dir="ltr">{disambiguator}</span> : null}
          </small></span>
          <time dateTime={chat.updatedAt ? new Date(chat.updatedAt).toISOString() : undefined}>{relativeTime(chat.updatedAt, now)}</time>
        </button>
      })}
    </section>
  }

  return <>
    <header className="lk-list-header">
      <h1>Sessions</h1>
      <button className="lk-icon" type="button" aria-label={filterIsSearch ? "Close search" : "Search sessions"} aria-expanded={filterIsSearch} onClick={() => setQuery(filterIsSearch ? null : "")}>
        {filterIsSearch ? <CloseIcon size={20} /> : <SearchIcon size={20} />}
      </button>
      <LkSettingsButton onClick={onSettings} />
    </header>
    {filterIsSearch ? <div className="lk-search"><input type="search" ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search sessions…" aria-label="Search sessions" onKeyDown={(event) => { if (event.key === "Escape") setQuery(null) }} /></div> : null}
    <div className="lk-chips" role="group" aria-label="Filter sessions">
      {chips.map(([id, label]) => <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}
    </div>
    <div className="lk-list-scroll" ref={listRef}>
      {error ? <p className="lk-inline-error" role="alert">{error}</p> : null}
      {section("Pinned", pinned)}
      {section("Live in terminal", recent.filter(inTerminal))}
      {section("Recent", recent.filter((chat) => !inTerminal(chat)))}
      {!visible.length ? <div className="lk-empty" role="status">
        {connecting || loadingOlder ? <><LoadingIcon size={20} /><strong>Loading sessions…</strong></>
          : !paired ? <><strong>Connect a machine to see your sessions.</strong><button className="lk-secondary" type="button" onClick={onSettings}>Open Settings</button></>
          : filter === "all" && !routes.length && !needle ? <><strong>No sessions available</strong><button className="lk-secondary" type="button" onClick={onRefresh}>Retry</button></>
          : <strong>{needle ? "No matching sessions" : filter === "working" ? "No sessions are working" : "No sessions yet"}</strong>}
      </div> : null}
      <div ref={olderRef} className="lk-list-end">
        {olderError ? <button type="button" className="lk-secondary" onClick={onRetryOlder}>Retry loading older sessions</button>
          : loadingOlder && visible.length ? <LoadingIcon size={18} /> : null}
      </div>
    </div>
    <button className="lk-new" type="button" disabled={!routes.length} onClick={() => setCreating(true)}><PlusIcon size={18} /> New</button>
    {creating ? <LkRouteSheet routes={routes} onPick={props.onCreate} onClose={() => setCreating(false)} /> : null}
    {pinMenu ? <LkSheet title={pinMenu.title} kind="menu" onClose={() => { suppressClick.current = ""; setPinMenu(null) }}>
      <div className="lk-chat-actions"><button type="button" onClick={() => { props.onTogglePin(pinMenu.key); suppressClick.current = ""; setPinMenu(null) }}>
        {props.pins.includes(pinMenu.key) ? "Unpin" : "Pin"}
      </button></div>
    </LkSheet> : null}
  </>
}

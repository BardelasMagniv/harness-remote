import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react"
import { Capacitor } from "@capacitor/core"
import { App } from "@capacitor/app"
import { subscribeAndroidCompanyApprovalActivation } from "../native-session-attention-android"
import { AgentIcon, ChatIcon, CloseIcon, PinIcon, PlusIcon, TaskListIcon } from "../Icons"
import { useDialogDismiss } from "../useDialogDismiss"
import type { LkLiveOptions } from "./voice-live-screen"
import { LK_COMPANY_AREAS, LkHomeDashboard, type LkHomeData } from "./home-dashboard"
import { frameMessage, lkPath, LK_BACK_REQUEST, PAPERCLIP_ORIGIN, TEAM_ORIGIN, type BoardInboxItem, type CompanySummary, type LkTextSize, type LkTheme, type StandupSession } from "./unified"
import { companyRunId } from "./company-operations"
import { LkCompanyRunBrowser, type CompanyRunView } from "./company-run-browser"
import type { LkCeoAction } from "./chat-list-view"

export type LkTab = "chats" | "inbox" | "tasks" | "team" | "home"
export type LkDetail = "continue" | "lineage" | "outcome"
export type LkConversationOptions = {
  detail: LkDetail | null
  onCloseDetail: () => void
  linkedHistory: ReactNode
  modelRequest: number
  focusComposer: boolean
  autoRead?: boolean
  live?: LkLiveOptions
}

export function LkBackIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
}

function OpenIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 5h6v6m0-6-8 8m6 0v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5" /></svg>
}

function InboxIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 13.5 6 5h12l3 8.5V19H3zM3 13h6l1 2h4l1-2h6" /></svg>
}

function HomeIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z" /></svg>
}

export function LkSheet({ title, children, onClose, busy = false, kind }: { title: string; children: ReactNode; onClose: () => void; busy?: boolean; kind?: "menu" }) {
  const dialogRef = useRef<HTMLElement>(null)
  const id = useId()
  useDialogDismiss(dialogRef, onClose, { enabled: !busy })
  // A touch that opened a long-press menu can synthesize a mousedown on the new backdrop
  // when released. Only a new pointer press outside the sheet should dismiss it.
  return <div className="lk-sheet-backdrop" data-kind={kind} onPointerDown={(event) => { if (!busy && event.target === event.currentTarget) onClose() }}>
    <section className="lk-sheet" role="dialog" aria-modal="true" aria-labelledby={id} aria-busy={busy || undefined} ref={dialogRef}>
      <header><h2 id={id}>{title}</h2><button className="lk-icon" type="button" data-lk-dismiss disabled={busy} onClick={onClose} aria-label="Close"><CloseIcon size={19} /></button></header>
      <div className="lk-sheet-content">{children}</div>
    </section>
  </div>
}

const TABS = [
  { tab: "chats", label: "Chats", Icon: ChatIcon }, { tab: "inbox", label: "Inbox", Icon: InboxIcon },
  { tab: "tasks", label: "Tasks", Icon: TaskListIcon }, { tab: "team", label: "Team", Icon: AgentIcon },
  { tab: "home", label: "Home", Icon: HomeIcon }
] as const

type FrameKey = "paperclip" | "team"
type Page = { section: string; title: string }
type ShellProps = {
  tab: LkTab
  onTabChange: (tab: LkTab) => void
  chatOpen: boolean
  list: ReactNode
  chat: ReactNode
  waiting: { key: string; title: string; open: () => void }[]
  teamFocus: StandupSession | null
  onTeamOpenChat: (session: StandupSession) => void
  onStartWeekly: () => Promise<boolean>
  settings?: ReactNode
  onOpenSettings: () => void
  summary: CompanySummary | null
  summaryState: "loading" | "ready" | "offline"
  companyChat: (Page & { key: string }) | null
  companyRuns: CompanyRunView | null
  onCompanyRunsChange: (view: CompanyRunView | null) => void
  ceo: LkCeoAction
  home: LkHomeData
  pins: readonly string[]
  onTogglePin: (key: string) => void
  onOpenAgent: (agentRef: string) => void
  onCloseAgent: () => void
  theme: LkTheme
  textSize: LkTextSize
}

export function LkChatShell({ tab, onTabChange, chatOpen, list, chat, waiting, teamFocus, onTeamOpenChat, onStartWeekly, settings, onOpenSettings, summary, summaryState, companyChat, companyRuns, onCompanyRunsChange, ceo, onOpenAgent, onCloseAgent, theme, textSize, home, pins, onTogglePin }: ShellProps) {
  const team = useRef<HTMLIFrameElement>(null)
  const paperclip = useRef<HTMLIFrameElement>(null)
  const [teamView, setTeamView] = useState<"call" | "standup" | "org" | "company">("call")
  const [standupAttempt, setStandupAttempt] = useState(0)
  const [standupFrame, setStandupFrame] = useState<"loading" | "ready" | "unavailable">("loading")
  const [teamPage, setTeamPage] = useState<Page | null>(null)
  const [companyMenu, setCompanyMenu] = useState(false)
  const [inboxPage, setInboxPage] = useState<BoardInboxItem | null>(null)
  const [createTask, setCreateTask] = useState(false)
  const [ready, setReady] = useState({ team: false, paperclip: false })
  const [framePath, setFramePath] = useState("")
  const [frameTitle, setFrameTitle] = useState("")
  const [slowFrame, setSlowFrame] = useState(false)
  const lastNav = useRef("")
  const pendingBack = useRef<{ frame: FrameKey; timer: number; fallback: () => void } | null>(null)
  const [weeklyConfirmation, setWeeklyConfirmation] = useState<string | null>(null)
  const [weeklySending, setWeeklySending] = useState(false)

  const runView = settings || chatOpen || companyChat ? null : companyRuns
  const page = settings || chatOpen || runView ? null : companyChat ?? (
    tab === "inbox" || tab === "home" ? inboxPage && { section: inboxPage.path, title: inboxPage.title }
      : tab === "tasks" ? { section: createTask ? "issues?lk-new-task=1" : "issues", title: "Tasks" }
        : tab === "team" ? teamView === "org" ? { section: "org", title: "Org" } : teamPage : null
  )
  const paperPath = page && summary ? (page.section.startsWith("/") ? page.section : `/${summary.company.prefix}/${page.section}`) : ""
  const showTeam = !settings && !chatOpen && !companyChat && !teamPage && tab === "team" && (teamView === "call" || teamView === "standup")
  const teamMode = teamView === "standup" ? "standup" : "roster"
  const standupConnecting = teamMode === "standup" && standupFrame !== "ready"
  const fullScreen = chatOpen || Boolean(companyChat) || Boolean(runView)

  const post = useCallback((frame: FrameKey, message: Record<string, unknown>) => {
    const target = frame === "team" ? team.current : paperclip.current
    target?.contentWindow?.postMessage({ ...message, v: 1 }, frame === "team" ? TEAM_ORIGIN : PAPERCLIP_ORIGIN)
  }, [])

  function pickTab(next: LkTab) {
    setCompanyMenu(false)
    setTeamPage(null)
    setInboxPage(null)
    setCreateTask(false)
    setTeamView("call")
    onTabChange(next)
  }

  const openCompanyApprovals = useRef<() => void>(() => undefined)
  openCompanyApprovals.current = () => {
    pickTab("team")
    setTeamView("company")
    setTeamPage({ section: "approvals", title: "Approvals" })
  }
  useEffect(() => subscribeAndroidCompanyApprovalActivation(() => openCompanyApprovals.current()), [])

  function appBack() {
    if (companyMenu) setCompanyMenu(false)
    else if (companyChat) onCloseAgent()
    else if (runView) onCompanyRunsChange(runView.run && !runView.direct ? {} : null)
    else if ((tab === "inbox" || tab === "home") && inboxPage) setInboxPage(null)
    else if (tab === "team" && teamPage) setTeamPage(null)
    else if (tab === "team" && teamView !== "call") setTeamView("call")
    else if (tab !== "chats") pickTab("chats")
    else if (Capacitor.getPlatform() === "android") void App.exitApp()
  }

  function back() {
    if (weeklyConfirmation) { cancelWeekly(); return }
    const frame = page && ready.paperclip ? "paperclip" : showTeam && ready.team ? "team" : null
    if (!frame) { appBack(); return }
    if (pendingBack.current) return
    const timer = window.setTimeout(() => {
      const pending = pendingBack.current
      pendingBack.current = null
      pending?.fallback()
    }, 500)
    pendingBack.current = { frame, timer, fallback: appBack }
    post(frame, { type: "lk-back" })
  }

  function reloadStandup() {
    setStandupFrame("loading")
    setStandupAttempt(attempt => attempt + 1)
  }

  function weeklyResult(request: string, status: "accepted" | "unconfirmed" | "cancelled") {
    post("team", { type: "lk-weekly-result", request, status })
  }
  function requestWeekly(request: string) {
    if (showTeam && teamView === "standup" && !weeklySending && !weeklyConfirmation) setWeeklyConfirmation(request)
  }
  function closeStandup() {
    if (showTeam && teamView === "standup" && !weeklyConfirmation) setTeamView("call")
  }
  async function confirmWeekly() {
    if (!weeklyConfirmation || weeklySending) return
    setWeeklySending(true)
    try { weeklyResult(weeklyConfirmation, await onStartWeekly() ? "accepted" : "unconfirmed") }
    catch { weeklyResult(weeklyConfirmation, "unconfirmed") }
    finally { setWeeklySending(false); setWeeklyConfirmation(null) }
  }
  function cancelWeekly() {
    if (!weeklyConfirmation || weeklySending) return
    weeklyResult(weeklyConfirmation, "cancelled")
    setWeeklyConfirmation(null)
  }
  const actions = useRef({ onOpenAgent, onTeamOpenChat, back, theme, textSize, requestWeekly, closeStandup })
  actions.current = { onOpenAgent, onTeamOpenChat, back, theme, textSize, requestWeekly, closeStandup }
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      const frame = event.source && event.source === paperclip.current?.contentWindow && event.origin === PAPERCLIP_ORIGIN
        ? "paperclip"
        : event.source && event.source === team.current?.contentWindow && event.origin === TEAM_ORIGIN ? "team" : null
      if (!frame) return
      const message = frameMessage(frame, event.data)
      if (!message) return
      switch (message.type) {
        case "lk-ready":
          post(frame, { type: "lk-theme", theme: actions.current.theme })
          if (frame === "paperclip") post(frame, { type: "lk-text-size", size: actions.current.textSize })
          if (frame === "team" && team.current?.dataset.mode === "standup") setStandupFrame("ready")
          setReady((value) => value[frame] ? value : { ...value, [frame]: true })
          break
        case "lk-route":
          setFramePath(message.path); setFrameTitle(message.title)
          break
        case "lk-back-result": {
          const pending = pendingBack.current
          if (!pending || pending.frame !== frame) break
          window.clearTimeout(pending.timer)
          pendingBack.current = null
          if (!message.handled) pending.fallback()
          break
        }
        case "lk-open-chat": actions.current.onTeamOpenChat(message); break
        case "lk-open-agent": actions.current.onOpenAgent(message.chatRef); break
        case "lk-open-chat-agent": actions.current.onOpenAgent(message.agentRef); break
        case "lk-weekly-start": actions.current.requestWeekly(message.request); break
        case "lk-standup-exit": actions.current.closeStandup(); break
      }
    }
    const nativeBack = (event: Event) => { event.preventDefault(); actions.current.back() }
    window.addEventListener("message", receive)
    window.addEventListener(LK_BACK_REQUEST, nativeBack)
    return () => {
      window.removeEventListener("message", receive)
      window.removeEventListener(LK_BACK_REQUEST, nativeBack)
      if (pendingBack.current) window.clearTimeout(pendingBack.current.timer)
      pendingBack.current = null
    }
  }, [post])

  useEffect(() => {
    post("paperclip", { type: "lk-theme", theme })
    post("team", { type: "lk-theme", theme })
  }, [post, theme])
  useEffect(() => { post("paperclip", { type: "lk-text-size", size: textSize }) }, [post, textSize])
  useEffect(() => {
    if (!showTeam || teamMode !== "standup" || standupFrame !== "loading") return
    const timer = window.setTimeout(() => setStandupFrame(value => value === "loading" ? "unavailable" : value), 6_000)
    return () => window.clearTimeout(timer)
  }, [showTeam, teamMode, standupFrame, standupAttempt])
  useEffect(() => {
    if (teamMode === "roster" && teamFocus && ready.team && showTeam) post("team", { type: "lk-focus-session", ...teamFocus })
  }, [teamMode, teamFocus, ready.team, showTeam, post])
  useEffect(() => {
    if (!paperPath) { lastNav.current = ""; return }
    if (!ready.paperclip || !lkPath(paperPath) || lastNav.current === paperPath) return
    lastNav.current = paperPath
    setFramePath("")
    setFrameTitle("")
    post("paperclip", { type: "lk-nav", path: paperPath })
  }, [paperPath, ready.paperclip, post])
  useEffect(() => {
    if (!page || ready.paperclip) { setSlowFrame(false); return }
    const timer = window.setTimeout(() => setSlowFrame(true), 6_000)
    return () => window.clearTimeout(timer)
  }, [Boolean(page), ready.paperclip])

  const inboxCount = waiting.length + (summary?.inbox.count ?? 0)
  const homeRoot = !settings && !companyChat && !runView && !chatOpen && tab === "home" && !inboxPage
  const sectionHeader = page && (tab !== "team" || companyChat || teamPage)
  const externalPath = framePath || paperPath
  return <div className="lk-shell" data-lk-tab={tab} data-chat-open={fullScreen || undefined} data-settings-open={Boolean(settings) || undefined}>
    <div className="lk-chats" hidden={tab !== "chats" || Boolean(settings) || Boolean(companyChat) || Boolean(runView)}>
      <aside className="lk-list" aria-label="Chats list">{list}</aside>
      <main className="lk-chat" aria-label="Chat">{chatOpen ? chat : <div className="lk-empty lk-desktop-empty"><ChatIcon size={25} /><strong>Open a chat</strong><span>Choose a chat or start a new one.</span></div>}</main>
    </div>
    {settings}
    {runView ? <LkCompanyRunBrowser view={runView} onSelect={(run) => onCompanyRunsChange({ run })} header={
      <header className="lk-section-header">
        <button className="lk-icon" type="button" onClick={appBack}
          aria-label={runView.run && !runView.direct ? "Back to Paperclip runs" : tab === "home" ? "Back to Home" : tab === "team" ? "Back to Company" : "Back to chats"}><LkBackIcon /></button>
        <h1>{runView.run ? "Run transcript" : "Paperclip runs"}</h1>
      </header>
    } /> : null}
    {homeRoot ? <LkHomeDashboard home={home} summary={summary} state={summaryState} ceo={ceo} onSettings={onOpenSettings}
      onOpenRun={(run) => onCompanyRunsChange(companyRunId(run.runId) ? { run, direct: true } : {})}
      onTeam={() => { pickTab("team"); setTeamView("company") }} onApprovalDetails={setInboxPage} onOpenAgent={onOpenAgent} /> : null}
    {!settings && !companyChat && !runView && tab === "team" && ceo.error ? <p className="lk-inline-error" role="alert">{ceo.error}</p> : null}
    {!settings && !companyChat && !runView && !chatOpen && tab === "team" && !teamPage ? <header className="lk-section-header lk-team-header"><h1>Team</h1><div className="lk-segments" role="group" aria-label="Team view">
      <button type="button" aria-pressed={teamView === "call"} onClick={() => setTeamView("call")}>Call</button>
      <button type="button" aria-pressed={teamView === "standup"} onClick={() => {
        if (teamView !== "standup") { reloadStandup(); setTeamView("standup") }
      }}>Standup</button>
      <button type="button" aria-pressed={teamView === "org"} onClick={() => setTeamView("org")}>Org</button>
      <button type="button" aria-pressed={teamView === "company"} onClick={() => setTeamView("company")}>Company</button>
    </div></header> : null}
    {!settings && !companyChat && !runView && !chatOpen && tab === "team" && teamView === "company" && !teamPage ? <main className="lk-home" aria-label="Company">
      <div className="lk-home-scroll lk-company-links">
        <button type="button" onClick={() => onCompanyRunsChange({})}>
          <ChatIcon size={19} /><span><strong>Paperclip runs</strong><small>Read-only agent transcripts</small></span><span aria-hidden="true">›</span>
        </button>
        {LK_COMPANY_AREAS.map(([title, section, description, Icon]) => <button key={section} type="button" onClick={() => setTeamPage({ section, title })}>
          <Icon size={19} /><span><strong>{title}</strong><small>{description}</small></span><span aria-hidden="true">›</span>
        </button>)}
      </div>
    </main> : null}
    {sectionHeader ? <header className="lk-section-header lk-frame-top">
      {companyChat || teamPage || inboxPage ? <button className="lk-icon" type="button" onClick={appBack} aria-label={companyChat ? "Back to chats" : teamPage ? "Back to Company" : tab === "home" ? "Back to Home" : "Back to Inbox"}><LkBackIcon /></button> : null}
      <h1>{page.title}</h1>
      {companyChat && pins.includes(companyChat.key) ? <span className="lk-row-pin" aria-label="Pinned"><PinIcon pinned size={15} /></span> : null}
      {companyChat ? <button type="button" className="lk-icon lk-more" aria-label="Chat actions" aria-haspopup="dialog" onClick={() => setCompanyMenu(true)}>⋯</button> : null}
      <a className="lk-icon" href={`${PAPERCLIP_ORIGIN}${externalPath || "/"}`} target="_blank" rel="noopener noreferrer" aria-label="Open in browser" title={frameTitle || "Open in browser"}><OpenIcon /></a>
    </header> : null}
    {companyChat && companyMenu ? <LkSheet title="Chat actions" kind="menu" onClose={() => setCompanyMenu(false)}>
      <div className="lk-chat-actions"><button type="button" onClick={() => { onTogglePin(companyChat.key); setCompanyMenu(false) }}>{pins.includes(companyChat.key) ? "Unpin" : "Pin"}</button></div>
    </LkSheet> : null}
    {!settings && !companyChat && !chatOpen && tab === "inbox" && !inboxPage ? <main className="lk-home lk-inbox" aria-label="Inbox">
      <header className="lk-section-header"><h1>Inbox</h1></header>
      <div className="lk-list-scroll">
        {waiting.length ? <section className="lk-list-section" aria-label="Waiting for you"><h2>Waiting for you</h2>
          {waiting.map((item) => <button className="lk-chat-row" type="button" key={item.key} onClick={item.open}>
            <span className="lk-status needs" aria-hidden="true" /><span className="lk-row-text"><strong>{item.title}</strong><small>Coding chat</small></span>
          </button>)}
        </section> : null}
        {summary?.inbox.items?.length ? <section className="lk-list-section" aria-label="Company"><h2>Company</h2>
          {summary.inbox.items.map((item) => <button className="lk-chat-row" type="button" key={`${item.kind}:${item.id}`} onClick={() => setInboxPage(item)}>
            <span className="lk-status needs" aria-hidden="true" /><span className="lk-row-text"><strong>{item.title}</strong>
              <small>{item.subtitle || (item.kind === "approval" ? "Approval" : item.kind === "decision" ? "Decision" : "Task")}</small></span>
            {item.updatedAt ? <time dateTime={new Date(item.updatedAt).toISOString()}>{new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(item.updatedAt)}</time> : null}
          </button>)}
        </section> : summary?.inbox.items ? (!waiting.length ? <div className="lk-empty"><strong>You’re caught up</strong></div> : null)
          : <div className="lk-empty" role="status"><strong>{summaryState === "loading" ? "Loading company inbox…" : "Company inbox unavailable"}</strong>
            {summary ? <a href={`${PAPERCLIP_ORIGIN}/${summary.company.prefix}/decisions`} target="_blank" rel="noopener noreferrer">Open Paperclip Inbox in browser</a> : null}
          </div>}
      </div>
    </main> : null}
    <div className="lk-team-embed" hidden={!showTeam}>
      <iframe key={teamMode === "standup" ? `standup:${standupAttempt}` : teamMode} data-mode={teamMode}
        title={teamMode === "standup" ? "Team standup" : "Everyone and session calls"} className="lk-frame"
        src={`${TEAM_ORIGIN}/?embed=${teamMode}`} ref={team} hidden={standupConnecting} allow="clipboard-write" />
      {standupConnecting ? <div className="lk-team-standup-status">
        <p role="status">{standupFrame === "loading" ? "Opening standup…" : "Could not open standup. Check your Tailscale connection and retry."}</p>
        {standupFrame === "unavailable" ? <button type="button" className="lk-secondary" onClick={reloadStandup}>Retry</button> : null}
      </div> : null}
    </div>
    <div className="lk-paperclip" hidden={!page}>
      <iframe title="Paperclip" className="lk-frame" src={`${PAPERCLIP_ORIGIN}/`} ref={paperclip} />
      {page && (!ready.paperclip || !summary) ? <div className="lk-frame-status" role="status">
        {summaryState === "offline" || slowFrame ? "Could not connect to the company. Check Tailscale or open in your browser." : "Loading company…"}
      </div> : null}
      {page && tab === "tasks" && !companyChat ? <button className="lk-new lk-new-task" type="button" disabled={!summary || !ready.paperclip} onClick={() => {
        if (createTask && lkPath(paperPath)) post("paperclip", { type: "lk-nav", path: paperPath })
        else setCreateTask(true)
      }}><PlusIcon size={18} /> New task</button> : null}
    </div>
    {weeklyConfirmation ? <LkSheet title="Start a team meeting?" busy={weeklySending} onClose={cancelWeekly}>
      <p>The CEO will ask each available department to report in Paperclip. This can start agent runs.</p>
      <div className="lk-ops-actions">
        <button type="button" className="lk-secondary" disabled={weeklySending} onClick={cancelWeekly}>Cancel</button>
        <button type="button" className="lk-primary" disabled={weeklySending} onClick={() => void confirmWeekly()}>
          {weeklySending ? "Asking the CEO…" : "Ask the CEO"}
        </button>
      </div>
    </LkSheet> : null}
    <nav className="lk-tabs" aria-label="Main navigation">
      {TABS.map(({ tab: item, label, Icon }) => {
        const count = item === "chats" ? waiting.length : item === "inbox" ? inboxCount : 0
        return <button key={item} type="button" data-lk-chats={item === "chats" ? true : undefined} aria-current={tab === item ? "page" : undefined} onClick={() => pickTab(item)}>
          <Icon size={20} /><span>{label}</span>{count ? <b aria-label={`${count} pending`}>{count}</b> : null}
        </button>
      })}
    </nav>
  </div>
}

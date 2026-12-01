import { AgentIcon, AlertIcon, ChatIcon, CommandIcon, FolderIcon, PinIcon, PlusIcon, PuzzleIcon, RefreshIcon, ServerIcon, SettingsIcon, ShieldIcon, SparkIcon, TaskListIcon } from "../Icons"
import type { CompanySummary } from "./unified"

export type HomeMachine = { key: string; name: string; state: "loading" | "online" | "offline" }
export type HomeChat = { key: string; title: string; subtitle: string; disabled?: boolean; open: () => void }
export type LkHomeData = {
  working: number
  needs: number
  loading: boolean
  machines: HomeMachine[]
  pinned: HomeChat[]
  last?: HomeChat
  onWorking: () => void
  onCreate: () => void
}

export const LK_COMPANY_AREAS = [
  ["Overview", "dashboard", "Company status at a glance", AgentIcon],
  ["Goals", "goals", "What the company is working toward", SparkIcon],
  ["Projects", "projects", "Active initiatives and their work", FolderIcon],
  ["Routines", "routines", "Scheduled agent jobs", CommandIcon],
  ["Approvals", "approvals", "Decisions the agents need from you", ShieldIcon],
  ["Costs & budgets", "activity/costs", "Usage and spending limits", TaskListIcon],
  ["Activity", "activity", "Recent agent and company events", RefreshIcon],
  ["Skills", "skills/studio", "What your agents know how to do", PuzzleIcon],
  ["Apps", "apps", "Connected tools and integrations", ServerIcon],
  ["Company settings", "company/settings", "Manage your company preferences", SettingsIcon]
] as const

export function LkHomeDashboard({ home, summary, state, onSettings, onNeeds, onMachines, onAgents, onCompany }: {
  home: LkHomeData
  summary: CompanySummary | null
  state: "loading" | "ready" | "offline"
  onSettings: () => void
  onNeeds: () => void
  onMachines: () => void
  onAgents: () => void
  onCompany: (section: string, title: string) => void
}) {
  const online = home.machines.filter((machine) => machine.state === "online").length
  const connecting = home.machines.some((machine) => machine.state === "loading")
  const companyState = state === "offline" ? "Company offline" : "Loading company…"
  const nativeState = home.loading ? "Checking chats…" : !home.machines.length ? "No machines paired" : !online ? "Machines offline" : ""
  const approving = summary?.approvals.pending ?? 0
  const needs = home.needs + approving
  const cards = [
    { label: "Working now", text: nativeState || `${home.working} running`, Icon: CommandIcon, click: home.onWorking },
    { label: "Needs you", text: needs ? `${needs} waiting` : nativeState || (summary ? "Nothing waiting" : companyState), Icon: AlertIcon, click: onNeeds },
    { label: "Machines", text: !home.machines.length ? home.loading ? "Checking machines…" : "No machines paired" : connecting ? `${online} online · checking` : `${online} online · ${home.machines.length - online} offline`, Icon: ServerIcon, click: onMachines },
    { label: "Company agents working", text: summary ? `${summary.agents.filter((agent) => agent.status === "running").length} running` : companyState, Icon: AgentIcon, click: onAgents },
    { label: "Company approvals", text: summary ? `${approving} pending` : companyState, Icon: ShieldIcon, click: () => onCompany("approvals", "Approvals") },
    { label: "Spend this month", text: !summary ? companyState : summary.spend ? new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(summary.spend.monthCents / 100) : "Not available", Icon: TaskListIcon, click: () => onCompany("activity/costs", "Costs & budgets") },
  ]
  return <main className="lk-home" aria-label="Home">
    <header className="lk-section-header lk-home-header"><h1>Home</h1><button type="button" className="lk-icon" onClick={onSettings} aria-label="App settings" title="App settings"><SettingsIcon size={20} /></button></header>
    <div className="lk-home-scroll lk-dashboard">
      <button type="button" className="lk-home-needs" onClick={onNeeds}><AlertIcon size={21} /><span><strong>Needs you</strong><small>{needs ? `${needs} waiting · Questions and approvals` : !summary && state === "loading" ? "Checking for questions and approvals…" : !summary ? "Company approvals unavailable" : nativeState || "You’re caught up"}</small></span>{needs ? <b>{needs}</b> : null}</button>
      <section aria-label="Quick dashboard"><h2>Quick dashboard</h2><div className="lk-home-grid">
        {cards.map(({label, text, Icon, click}) => <button type="button" key={label} onClick={click}><Icon size={19} /><span><strong>{label}</strong><small>{text}</small></span></button>)}
      </div>{summary && state === "offline" ? <p className="lk-home-note">Company offline · showing the last update</p> : null}</section>
      <section aria-label="Quick actions"><h2>Quick actions</h2><div className="lk-home-grid">
        <button type="button" onClick={home.onCreate} disabled={!online}><PlusIcon size={20} /><span><strong>New chat</strong><small>{online ? "Choose a project" : nativeState || "Checking machines…"}</small></span></button>
        <button type="button" onClick={home.last?.open} disabled={!home.last || home.last.disabled}><ChatIcon size={19} /><span><strong>Continue last chat</strong><small>{home.last?.title || "No chat opened yet"}</small></span></button>
      </div></section>
      <section aria-label="Pinned"><h2>Pinned</h2>{home.pinned.length ? <div className="lk-home-pins">{home.pinned.map((chat) => <button key={chat.key} type="button" onClick={chat.open} disabled={chat.disabled}><PinIcon pinned size={15} /><span><strong>{chat.title}</strong><small>{chat.subtitle}</small></span></button>)}</div> : <p className="lk-home-note">{home.loading ? "Loading pinned chats…" : "No pinned chats to show. Pin a chat from its menu."}</p>}</section>
      <section aria-label="Company"><h2>Company</h2><div className="lk-home-grid lk-company-grid">
        {LK_COMPANY_AREAS.map(([label, section, purpose, Icon]) => <button type="button" key={section} onClick={() => onCompany(section, label)}><Icon size={19} /><span><strong>{label}</strong><small>{purpose}</small></span></button>)}
      </div></section>
    </div>
  </main>
}

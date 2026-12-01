import { useEffect, useId, useRef, type ReactNode } from "react"
import { ChatIcon, CloseIcon, ServerIcon, TaskListIcon } from "../Icons"
import { useDialogDismiss } from "../useDialogDismiss"

export type LkTab = "chats" | "team" | "company"
export type LkDetail = "continue" | "lineage" | "outcome"
export type LkConversationOptions = {
  detail: LkDetail | null
  onCloseDetail: () => void
  linkedHistory: ReactNode
  modelRequest: number
  focusComposer: boolean
}

const TEAM_URL = "https://ax42.tail833b45.ts.net:8443/"
const TEAM_ORIGIN = new URL(TEAM_URL).origin
const COMPANY_URL = "https://ax42.tail833b45.ts.net:8445/"
const SESSION_ID = /^[A-Za-z0-9_-]{6,128}$/

export function lkCanOpenInTeam(backend: string, sessionId: string) {
  return backend === "omp" && SESSION_ID.test(sessionId)
}

export function LkBackIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
}

function OpenIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 5h6v6m0-6-8 8m6 0v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5" /></svg>
}

export function LkSheet({ title, children, onClose, busy = false, kind }: { title: string; children: ReactNode; onClose: () => void; busy?: boolean; kind?: "menu" }) {
  const dialogRef = useRef<HTMLElement>(null)
  const id = useId()
  useDialogDismiss(dialogRef, onClose, { enabled: !busy })
  return <div className="lk-sheet-backdrop" data-kind={kind} onMouseDown={(event) => { if (!busy && event.target === event.currentTarget) onClose() }}>
    <section className="lk-sheet" role="dialog" aria-modal="true" aria-labelledby={id} aria-busy={busy || undefined} ref={dialogRef}>
      <header><h2 id={id}>{title}</h2><button className="lk-icon" type="button" data-lk-dismiss disabled={busy} onClick={onClose} aria-label="Close"><CloseIcon size={19} /></button></header>
      <div className="lk-sheet-content">{children}</div>
    </section>
  </div>
}

type ShellProps = {
  tab: LkTab
  onTabChange: (tab: LkTab) => void
  chatOpen: boolean
  list: ReactNode
  chat: ReactNode
  needsCount: number
  teamPin: string | null
  onTeamOpenChat: (sessionId: string) => void
  settings?: ReactNode
}

export function LkChatShell({ tab, onTabChange, chatOpen, list, chat, needsCount, teamPin, onTeamOpenChat, settings }: ShellProps) {
  const team = useRef<HTMLIFrameElement>(null)
  const openChatRef = useRef(onTeamOpenChat)
  openChatRef.current = onTeamOpenChat
  const teamUrl = teamPin ? `${TEAM_URL}?embed=1&pin=${encodeURIComponent(teamPin)}&pproj=_omp` : `${TEAM_URL}?embed=1`
  useEffect(() => {
    const listener = (event: MessageEvent<unknown>) => {
      if (event.origin !== TEAM_ORIGIN || event.source !== team.current?.contentWindow) return
      const message = event.data
      if (!message || typeof message !== "object" || !("type" in message) || message.type !== "lk-open-chat"
        || !("agent" in message) || message.agent !== "omp" || !("sessionId" in message)
        || typeof message.sessionId !== "string" || !SESSION_ID.test(message.sessionId)) return
      openChatRef.current(message.sessionId)
    }
    window.addEventListener("message", listener)
    return () => window.removeEventListener("message", listener)
  }, [])

  return <div className="lk-shell" data-lk-tab={tab} data-chat-open={chatOpen || undefined} data-settings-open={Boolean(settings) || undefined}>
    <div className="lk-chats" hidden={tab !== "chats" || Boolean(settings)}>
      <aside className="lk-list" aria-label="Chats list">{list}</aside>
      <main className="lk-chat" aria-label="Chat">{chatOpen ? chat : <div className="lk-empty lk-desktop-empty"><ChatIcon size={25} /><strong>Open a chat</strong><span>Choose a chat or start a new one.</span></div>}</main>
    </div>
    {settings}
    {!settings && tab === "team" ? <iframe title="Team · Agent Standup" className="lk-frame" src={teamUrl} ref={team} /> : null}
    {!settings && tab === "company" ? <section className="lk-company">
      <header><span>Company</span><a className="lk-icon" href={COMPANY_URL} target="_blank" rel="noopener noreferrer" title="Open in browser" aria-label="Open in browser"><OpenIcon /></a></header>
      <iframe title="Company · Paperclip" className="lk-frame" src={COMPANY_URL} />
    </section> : null}
    {settings || !chatOpen || tab !== "chats" ? <nav className="lk-tabs" aria-label="Main navigation">
      <button type="button" data-lk-chats aria-current={tab === "chats" ? "page" : undefined} onClick={() => onTabChange("chats")}><ChatIcon size={21} /><span>Chats</span>{needsCount ? <b aria-label={`${needsCount} need you`}>{needsCount}</b> : null}</button>
      <button type="button" aria-current={tab === "team" ? "page" : undefined} onClick={() => onTabChange("team")}><TaskListIcon size={21} /><span>Team</span></button>
      <button type="button" aria-current={tab === "company" ? "page" : undefined} onClick={() => onTabChange("company")}><ServerIcon size={21} /><span>Company</span></button>
    </nav> : null}
  </div>
}

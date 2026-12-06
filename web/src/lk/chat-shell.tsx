import { useEffect, useId, useRef, type ReactNode } from "react"
import { AgentIcon, AlertIcon, ChatIcon, CloseIcon, SettingsIcon } from "../Icons"
import { useDialogDismiss } from "../useDialogDismiss"
import type { LkLiveOptions } from "./voice-live-screen"
import { LkHomeDashboard, type LkHomeData } from "./home-dashboard"
import { LkNeedsYou } from "./needs-you"
import { needsYouCopy, needsYouLocale } from "./needs-you-copy"
import { LkStandup } from "./standup-panel"
import { LK_BACK_REQUEST } from "./unified"

function ZoomIcon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="3" /><path d="m16 10 5-3v10l-5-3" /></svg>
}

const TABS = [
  { tab: "sessions", label: "Sessions", Icon: ChatIcon },
  { tab: "needs", label: "Needs you", Icon: AlertIcon },
  { tab: "dashboard", label: "Dashboard", Icon: AgentIcon },
  { tab: "zoom", label: "Zoom", Icon: ZoomIcon },
] as const
export type LkTab = typeof TABS[number]["tab"]
export type LkConversationOptions = {
  modelRequest: number
  focusComposer: boolean
  autoRead?: boolean
  live?: LkLiveOptions
}

export function LkBackIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
}

export function LkSettingsButton({ onClick, mobile = false }: { onClick: () => void; mobile?: boolean }) {
  return <button type="button" className={`lk-icon${mobile ? " lk-chat-settings" : ""}`} onClick={onClick} aria-label="App settings" title="App settings"><SettingsIcon size={20} /></button>
}

export function LkSheet({ title, children, onClose, busy = false, kind }: { title: string; children: ReactNode; onClose: () => void; busy?: boolean; kind?: "menu" }) {
  const dialogRef = useRef<HTMLElement>(null)
  const id = useId()
  useDialogDismiss(dialogRef, onClose, { enabled: !busy })
  // Releasing a long press must not dismiss the newly opened sheet.
  return <div className="lk-sheet-backdrop" data-kind={kind} onPointerDown={(event) => { if (!busy && event.target === event.currentTarget) onClose() }}>
    <section className="lk-sheet" role="dialog" aria-modal="true" aria-labelledby={id} aria-busy={busy || undefined} ref={dialogRef}>
      <header><h2 id={id} dir="auto">{title}</h2><button className="lk-icon" type="button" data-lk-dismiss disabled={busy} onClick={onClose} aria-label="Close"><CloseIcon size={19} /></button></header>
      <div className="lk-sheet-content">{children}</div>
    </section>
  </div>
}

export function LkChatShell({ tab, onTabChange, chatOpen, list, chat, settings, onOpenSettings, home }: {
  tab: LkTab; onTabChange: (tab: LkTab) => void; chatOpen: boolean; list: ReactNode; chat: ReactNode
  settings?: ReactNode; onOpenSettings: () => void; home: LkHomeData
}) {
  useEffect(() => {
    if (tab === "sessions") return
    const back = (event: Event) => { event.preventDefault(); onTabChange("sessions") }
    window.addEventListener(LK_BACK_REQUEST, back)
    return () => window.removeEventListener(LK_BACK_REQUEST, back)
  }, [tab, onTabChange])
  const active = TABS.find((item) => item.tab === tab)
  const locale = needsYouLocale()
  const needsLabel = needsYouCopy(locale)("Needs you")
  return <div className="lk-shell" data-lk-tab={tab} data-chat-open={chatOpen || undefined} data-settings-open={Boolean(settings) || undefined}>
    <div className="lk-chats" hidden={tab !== "sessions" || Boolean(settings)}>
      <aside className="lk-list" aria-label="Sessions list">{list}</aside>
      <main className="lk-chat" aria-label="Session">{chatOpen ? chat : <div className="lk-empty lk-desktop-empty"><ChatIcon size={25} /><strong>Open a session</strong><span>Choose a session or start a new one.</span></div>}</main>
    </div>
    {settings}
    {!settings && tab !== "sessions" ? <main className="lk-home" aria-label={tab === "needs" ? needsLabel : active?.label}
      lang={tab === "needs" ? locale : undefined} dir={tab === "needs" && locale === "he" ? "rtl" : undefined}>
      <header className="lk-section-header lk-home-header"><h1>{tab === "needs" ? needsLabel : active?.label}</h1><LkSettingsButton onClick={onOpenSettings} /></header>
      {tab === "needs" ? <LkNeedsYou requests={home.requests} loading={home.loading} openError={home.attentionError} locale={locale} />
        : tab === "dashboard" ? <LkHomeDashboard home={home} /> : <LkStandup home={home} openNeedsYou={() => onTabChange("needs")} />}
    </main> : null}
    <nav className="lk-tabs" aria-label="Main navigation">
      {TABS.map(({ tab: item, label, Icon }) => {
        const count = item === "needs" ? home.requests.filter((request) => !request.outcome).length : 0
        return <button key={item} type="button" aria-current={tab === item ? "page" : undefined} onClick={() => onTabChange(item)}>
          <Icon size={20} /><span lang={item === "needs" ? locale : undefined}>{item === "needs" ? needsLabel : label}</span>{count ? <b aria-label={`${count} pending`}>{count}</b> : null}
        </button>
      })}
    </nav>
  </div>
}

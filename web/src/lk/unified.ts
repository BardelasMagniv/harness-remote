export const PAPERCLIP_ORIGIN = "https://ax42.tail833b45.ts.net:8445"
export const TEAM_ORIGIN = "https://ax42.tail833b45.ts.net:8443"
export const LK_BACK_REQUEST = "lk-chats:navigate-back"
export type LkTheme = "dark" | "light"
export type LkTextSize = "s" | "m" | "l"
export const LK_TEXT_SIZE_STORAGE = "lk-chats.text-size.v1"

export function loadLkTextSize(): LkTextSize {
  try {
    const saved = localStorage.getItem(LK_TEXT_SIZE_STORAGE)
    if (saved === "s" || saved === "l") return saved
  } catch { /* Browser storage is optional. */ }
  return "m"
}
export type StandupAgent = "omp" | "claude" | "codex"
export type StandupSession = { sessionId: string; agent: StandupAgent }
export type CompanyChat = { agentRef: string; agentName: string; title: string; updatedAt: number; unread: boolean }
export type BoardInboxItem = { kind: "approval" | "decision" | "issue"; id: string; title: string; subtitle: string; updatedAt: number; path: string; status?: "pending" | "revision_requested" }
export type CompanySummary = {
  company: { id: string; name: string; prefix: string }
  inbox: { count: number; items: BoardInboxItem[] | null }
  approvals: { pending: number }
  agents: { id: string; name: string; role: string; status: string; lastActiveAt: number; chatRef: string }[]
  chats: CompanyChat[]
  spend: { monthCents: number } | null
}

type FrameMessage =
  | { type: "lk-ready"; v: 1 }
  | { type: "lk-route"; v: 1; path: string; title: string; canGoBack: boolean }
  | { type: "lk-back-result"; v: 1; handled: boolean }
  | { type: "lk-open-chat-agent"; v: 1; agentRef: string }
  | { type: "lk-open-agent"; v: 1; agentId: string; chatRef: string }
  | ({ type: "lk-open-chat"; v: 1 } & StandupSession)
  | { type: "lk-standup-request"; v: 1; request: string; since: number; until: number }
  | { type: "lk-standup-source"; v: 1; request: string; ref: number }
  | { type: "lk-standup-exit"; v: 1 }

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype)
}

function text(value: unknown, max = 160): value is string {
  return typeof value === "string" && value.length <= max
}

function ref(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function timestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  return typeof value === "string" ? Date.parse(value) || 0 : 0
}

export function parseCompanySummary(value: unknown): CompanySummary | null {
  if (!record(value)) return null
  const { company, inbox, approvals, agents, chats, spend } = value
  if (!record(company) || !ref(company.id) || !ref(company.prefix) || !text(company.name)
    || !record(inbox) || !count(inbox.count) || !record(approvals) || !count(approvals.pending)
    || !Array.isArray(agents) || !Array.isArray(chats)) return null
  const prefix = company.prefix.toLowerCase()
  const items = Array.isArray(inbox.items) ? inbox.items.flatMap((item): BoardInboxItem[] => {
    if (!record(item) || (item.kind !== "approval" && item.kind !== "decision" && item.kind !== "issue")
      || !ref(item.id) || !text(item.title, 512) || !text(item.subtitle, 512) || !lkPath(item.path)) return []
    const url = new URL(item.path, PAPERCLIP_ORIGIN)
    if (url.origin !== PAPERCLIP_ORIGIN || url.pathname.split("/")[1].toLowerCase() !== prefix) return []
    if (item.kind === "approval" && (url.pathname.split("/").slice(2).join("/") !== `approvals/${item.id}` || url.search || url.hash)) return []
    return [{ kind: item.kind, id: item.id, title: item.title, subtitle: item.subtitle, updatedAt: timestamp(item.updatedAt), path: item.path,
      ...(item.kind === "approval" && (item.status === "pending" || item.status === "revision_requested") ? { status: item.status } : {})
    }]
  }).sort((a, b) => b.updatedAt - a.updatedAt) : null
  return {
    company: { id: company.id, prefix: company.prefix, name: company.name },
    inbox: { count: inbox.count, items }, approvals: { pending: approvals.pending },
    agents: agents.flatMap((agent) => record(agent) && ref(agent.id) && ref(agent.chatRef)
      && text(agent.name) && text(agent.role) && text(agent.status) ? [{
        id: agent.id, name: agent.name, role: agent.role, status: agent.status,
        lastActiveAt: timestamp(agent.lastActiveAt), chatRef: agent.chatRef
      }] : []),
    chats: chats.flatMap((chat) => record(chat) && ref(chat.agentRef) && text(chat.agentName)
      && text(chat.title, 512) && typeof chat.unread === "boolean" ? [{
        agentRef: chat.agentRef, agentName: chat.agentName, title: chat.title,
        updatedAt: timestamp(chat.updatedAt), unread: chat.unread
      }] : []),
    spend: record(spend) && count(spend.monthCents) ? { monthCents: spend.monthCents } : null
  }
}

export function lkPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 512 && /^\/[^/]/.test(value)
    && !/[\\\x00-\x20\x7f]|%5c/i.test(value)
}

export function standupAgent(value: unknown): value is StandupAgent {
  return value === "omp" || value === "claude" || value === "codex"
}

export function standupSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{6,128}$/.test(value)
}

export function frameMessage(frame: "team" | "paperclip", value: unknown): FrameMessage | null {
  if (!record(value) || value.v !== 1 || typeof value.type !== "string") return null
  try {
    const serialized = JSON.stringify(value)
    if (serialized.length > 4096 || new TextEncoder().encode(serialized).length > 4096) return null
  } catch { return null }
  const v = 1 as const
  switch (value.type) {
    case "lk-ready": return { type: value.type, v }
    case "lk-back-result": return typeof value.handled === "boolean" ? { type: value.type, v, handled: value.handled } : null
    case "lk-route": return frame === "paperclip" && lkPath(value.path) && text(value.title, 512)
      && typeof value.canGoBack === "boolean" ? { type: value.type, v, path: value.path, title: value.title, canGoBack: value.canGoBack } : null
    case "lk-open-chat-agent": return frame === "paperclip" && ref(value.agentRef) ? { type: value.type, v, agentRef: value.agentRef } : null
    case "lk-open-agent": return frame === "team" && ref(value.agentId) && ref(value.chatRef)
      ? { type: value.type, v, agentId: value.agentId, chatRef: value.chatRef } : null
    case "lk-open-chat": return frame === "team" && standupSessionId(value.sessionId) && standupAgent(value.agent)
      ? { type: value.type, v, sessionId: value.sessionId, agent: value.agent } : null
    case "lk-standup-request": return frame === "team" && ref(value.request) && count(value.since) && count(value.until)
      && value.since < value.until && value.until - value.since <= 7 * 24 * 3600e3 && Math.abs(value.until - Date.now()) < 60_000
      ? { type: value.type, v, request: value.request, since: value.since, until: value.until } : null
    case "lk-standup-source": return frame === "team" && ref(value.request) && count(value.ref) && value.ref < 64
      ? { type: value.type, v, request: value.request, ref: value.ref } : null
    case "lk-standup-exit": return frame === "team" ? { type: value.type, v } : null
    default: return null
  }
}

import type { MessageFeed } from "../message-pages"

export type ChatStatus = "needs" | "working" | "unread" | "idle" | "failed"

type ChatIdentity = {
  sessionId: string
  backend: string
  machine: string
  machineId: string
  store?: string
  title: string
  updatedAt: number
  status: ChatStatus
  attached: boolean
  primary?: boolean
  neverUsed?: boolean
}

export const UNTITLED_CHAT = "Untitled chat"
const TITLE_CACHE = "lk-chats.prompt-titles.v1"
export const LK_CHAT_TITLES_CHANGED = "lk-chats:prompt-titles-changed"

export function chatTitle(title?: string, firstPrompt?: string): string {
  const flat = title?.replace(/\s+/g, " ").trim()
  if (flat && !/^(?:untitled (?:session|chat)|session [0-9a-f]{6,}(?:-[0-9a-f]+)*)$/i.test(flat)) return flat
  return firstPrompt?.replace(/\s+/g, " ").trim().slice(0, 160) || UNTITLED_CHAT
}

export function isNeverUsedOmpChat({ backend, directory, title, status, time }: {
  backend: string
  directory: string
  title?: string
  status: string
  time?: { created: number; updated: number }
}): boolean {
  // On ax42 the OMP index often reports equal timestamps even for real chats. Limit this
  // heuristic to the bridge's startup directory, and keep rows with any evidence of use.
  return backend === "omp" && directory.replace(/\/+$/, "") === "/home/kfir/code"
    && status === "idle" && chatTitle(title) === UNTITLED_CHAT
    && Boolean(time && time.created > 0 && time.created === time.updated)
}

export function firstPromptTitle({ messages, hasMore }: Pick<MessageFeed, "messages" | "hasMore">): string | undefined {
  if (hasMore) return undefined
  const first = messages.find(({ info }) => info.role === "user" && !info.queued)
  const text = first?.parts.filter(({ type }) => type === "text").map(({ text }) => text || "").join(" ").replace(/\s+/g, " ").trim()
  if (!text) return undefined
  const characters = Array.from(text)
  return characters.length > 60 ? `${characters.slice(0, 59).join("").trimEnd()}…` : text
}

export function loadPromptTitles(): Map<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TITLE_CACHE) || "null")
    return new Map(Array.isArray(saved) ? saved.filter((pair): pair is [string, string] =>
      Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") : [])
  } catch { return new Map() }
}

export function rememberFirstPromptTitle(routeKey: string, page: MessageFeed) {
  if (page.hasMore) return
  const titles = loadPromptTitles()
  if (titles.has(routeKey)) return
  const title = firstPromptTitle(page)
  if (!title) return
  titles.set(routeKey, title)
  try {
    localStorage.setItem(TITLE_CACHE, JSON.stringify([...titles].slice(-256)))
    window.dispatchEvent(new Event(LK_CHAT_TITLES_CHANGED))
  } catch { /* A disabled local cache must not interrupt chat history. */ }
}

export function duplicateChatLabels(rows: readonly { key: string; title: string; sessionId: string }[]): Map<string, string> {
  const byTitle = new Map<string, typeof rows[number][]>()
  for (const row of rows) {
    const title = row.title.trim().toLowerCase()
    if (title === UNTITLED_CHAT.toLowerCase()) continue
    const matches = byTitle.get(title)
    if (matches) matches.push(row)
    else byTitle.set(title, [row])
  }
  const labels = new Map<string, string>()
  for (const matches of byTitle.values()) {
    if (matches.length < 2) continue
    const suffixes = matches.map(({ sessionId }) => sessionId.slice(-6))
    const counts = new Map<string, number>()
    for (const suffix of suffixes) counts.set(suffix, (counts.get(suffix) ?? 0) + 1)
    const repeat = new Map<string, number>()
    matches.forEach(({ key }, index) => {
      const suffix = suffixes[index]
      const ordinal = (repeat.get(suffix) ?? 0) + 1
      repeat.set(suffix, ordinal)
      labels.set(key, counts.get(suffix) === 1 ? `#${suffix}` : `#${suffix}/${ordinal}`)
    })
  }
  return labels
}

export function chatGroupKey(chat: Pick<ChatIdentity, "backend" | "sessionId" | "machineId" | "store">): string {
  return `${chat.store ?? chat.machineId}\u0000${chat.backend}\u0000${chat.sessionId}`
}

function rank(account: ChatIdentity): number {
  if (account.status === "needs") return 4
  if (account.status === "working") return 3
  if (account.attached) return 2
  return (account.primary ?? account.machine.toLowerCase() === "server") ? 1 : 0
}

export type GroupedChat<T> = T & { key: string; accounts: T[]; neverUsed: boolean }

export function groupChats<T extends ChatIdentity>(rows: readonly T[], machineId?: string): GroupedChat<T>[] {
  const byKey = new Map<string, T[]>()
  for (const row of rows) {
    const key = chatGroupKey(row)
    const accounts = byKey.get(key)
    if (accounts) accounts.push(row)
    else byKey.set(key, [row])
  }
  return [...byKey].flatMap(([key, accounts]) => {
    accounts.sort((a, b) => rank(b) - rank(a)
      || Number(b.attached) - Number(a.attached)
      || Number(Boolean(b.primary)) - Number(Boolean(a.primary))
      || b.updatedAt - a.updatedAt
      || a.machineId.localeCompare(b.machineId))
    const preferred = machineId ? accounts.find((account) => account.machineId === machineId) : accounts[0]
    if (!preferred) return []
    const title = preferred.title === UNTITLED_CHAT
      ? accounts.find((account) => account.title !== UNTITLED_CHAT)?.title ?? preferred.title
      : preferred.title
    const status = preferred.status === "idle"
      ? accounts.find((account) => account.status === "unread")?.status ?? preferred.status
      : preferred.status
    let updatedAt = preferred.updatedAt
    for (const account of accounts) updatedAt = Math.max(updatedAt, account.updatedAt)
    return [{ ...preferred, key, title, status, updatedAt, accounts, neverUsed: accounts.every((account) => account.neverUsed) }]
  }).sort((a, b) => Number(b.status === "needs") - Number(a.status === "needs") || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key))
}

export function withPromptTitle<T extends ChatIdentity & { routeKey: string }>(chat: GroupedChat<T>, titles: ReadonlyMap<string, string>): GroupedChat<T> {
  if (chat.title !== UNTITLED_CHAT) return chat
  for (const { routeKey } of chat.accounts) {
    const title = titles.get(routeKey)
    if (title) return { ...chat, title, neverUsed: false }
  }
  return chat
}

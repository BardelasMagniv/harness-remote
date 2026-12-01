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
}

export const UNTITLED_CHAT = "Untitled chat"

export function chatTitle(title?: string, firstPrompt?: string): string {
  const flat = title?.replace(/\s+/g, " ").trim()
  if (flat && !/^(?:untitled (?:session|chat)|session [0-9a-f]{6,}(?:-[0-9a-f]+)*)$/i.test(flat)) return flat
  return firstPrompt?.replace(/\s+/g, " ").trim().slice(0, 160) || UNTITLED_CHAT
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

export type GroupedChat<T> = T & { key: string; accounts: T[] }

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
    return [{ ...preferred, key, title, status, updatedAt, accounts }]
  }).sort((a, b) => Number(b.status === "needs") - Number(a.status === "needs") || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key))
}

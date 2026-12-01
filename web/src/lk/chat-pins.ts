const PINS = "lk-chats.pins.v1"
const LAST = "lk-chats.last-open.v1"

type PinRow = { key: string } | { agentRef: string }
export function chatPinKey(row: PinRow): string {
  return "agentRef" in row ? `company:${row.agentRef}` : row.key
}

export function partitionPinned<T extends PinRow>(rows: readonly T[], pins: readonly string[]): { pinned: T[]; recent: T[] } {
  const matches = new Map<string, T>()
  const index = new Set(pins)
  const recent: T[] = []
  for (const row of rows) {
    const key = chatPinKey(row)
    if (index.has(key)) matches.set(key, row)
    else recent.push(row)
  }
  const pinned: T[] = []
  for (const key of pins) {
    const row = matches.get(key)
    if (row) pinned.push(row)
  }
  return { pinned, recent }
}

export function splitChatSections<T extends { key: string; status: string; updatedAt: number }, U extends { agentRef: string; updatedAt: number }>(
  native: readonly T[], company: readonly U[], pins: readonly string[]
) {
  const needs: T[] = []
  const other: (T | U)[] = [...company]
  for (const row of native) (row.status === "needs" ? needs : other).push(row)
  other.sort((a, b) => b.updatedAt - a.updatedAt)
  return { needs, ...partitionPinned(other, pins) }
}

export function togglePin(pins: readonly string[], key: string): string[] {
  return pins.includes(key) ? pins.filter((pin) => pin !== key) : [key, ...pins]
}

export function readChatPins(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PINS) || "null")
    if (Array.isArray(value)) return [...new Set(value.filter((pin): pin is string => typeof pin === "string" && pin.length > 0))]
  } catch { /* Optional browser storage. */ }
  return []
}

export function writeChatPins(pins: readonly string[]) {
  try { localStorage.setItem(PINS, JSON.stringify(pins)) } catch { /* Current tab still works. */ }
}

export function readLastChat(): string {
  try { return localStorage.getItem(LAST) || "" } catch { return "" }
}

export function writeLastChat(key: string) {
  try { localStorage.setItem(LAST, key) } catch { /* Current tab still works. */ }
}
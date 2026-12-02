const PINS = "lk-chats.pins.v1"

export function partitionPinned<T extends { key: string }>(rows: readonly T[], pins: readonly string[]): { pinned: T[]; recent: T[] } {
  const index = new Set(pins)
  const pinned: T[] = []
  const recent: T[] = []
  for (const row of rows) (index.has(row.key) ? pinned : recent).push(row)
  return { pinned, recent }
}

export function migratePins<T extends { key: string; accounts: readonly { machineId: string; backend: string; sessionId: string }[] }>(pins: string[], rows: readonly T[]): string[] {
  const aliases = new Map<string, string>()
  const saved = new Set(pins)
  for (const { key, accounts } of rows) {
    for (const account of accounts) {
      const old = `${account.machineId}\u0000${account.backend}\u0000${account.sessionId}`
      if (old !== key && saved.has(old)) aliases.set(old, key)
    }
  }
  return aliases.size ? [...new Set(pins.map((pin) => aliases.get(pin) ?? pin))] : pins
}

export function togglePin(pins: readonly string[], key: string): string[] {
  return pins.includes(key) ? pins.filter((pin) => pin !== key) : [key, ...pins]
}

export function readChatPins(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PINS) || "null")
    if (Array.isArray(value)) return [...new Set(value.filter((pin): pin is string => typeof pin === "string" && pin.split("\u0000").length === 3))]
  } catch { /* Optional browser storage. */ }
  return []
}

export function writeChatPins(pins: readonly string[]) {
  try { localStorage.setItem(PINS, JSON.stringify(pins)) } catch { /* Current tab still works. */ }
}
export const LK_BACK_REQUEST = "lk-chats:navigate-back"
export type LkTextSize = "s" | "m" | "l"
export const LK_TEXT_SIZE_STORAGE = "lk-chats.text-size.v1"

export function loadLkTextSize(): LkTextSize {
  try {
    const saved = localStorage.getItem(LK_TEXT_SIZE_STORAGE)
    if (saved === "s" || saved === "l") return saved
  } catch { /* Browser storage is optional. */ }
  return "m"
}

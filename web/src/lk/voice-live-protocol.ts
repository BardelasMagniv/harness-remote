export function wireRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function liveDelegationRequest(value: unknown): { id: string; text: string } | null {
  const event = wireRecord(value)
  if (event?.type !== "delegation.created") return null
  const item = wireRecord(event.item)
  if (item?.type !== "delegation" || item.target !== "client" || typeof item.id !== "string"
    || !item.id || item.id.length > 256 || !Array.isArray(item.content)) return null
  const text = item.content.map((part) => {
    const content = wireRecord(part)
    return content?.type === "input_text" && typeof content.text === "string" ? content.text.trim() : ""
  }).filter(Boolean).join("\n")
  return text && text.length <= 24_000 ? { id: item.id, text } : null
}

type NativeVoiceMessage = { info: { role: string }; taskdesk?: { runId?: string; kind?: string }; parts: ReadonlyArray<{ type: string; text?: string }> }

export function replyPlainText(message: NativeVoiceMessage): string {
  return message.parts.map((part) => part.type === "text" ? part.text?.trim() || "" : "").filter(Boolean).join("\n")
}

export function nativeLiveReply(timeline: readonly NativeVoiceMessage[], turn: string): string {
  for (let index = timeline.length - 1; index >= 0; index--) {
    const message = timeline[index]
    if (message.info.role !== "assistant" || message.taskdesk?.runId !== turn || message.taskdesk.kind === "error") continue
    const text = replyPlainText(message)
    if (text) return text
  }
  return ""
}

export function liveContextText(text: string): string {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(text)
  if (bytes.length <= 32_768) return text
  const remainder = "\n\nThe full reply is available in the chat."
  return new TextDecoder("utf-8", { fatal: true })
    .decode(bytes.subarray(0, utf8Break(bytes, 32_768 - encoder.encode(remainder).length))) + remainder
}

function utf8Break(bytes: Uint8Array, at: number): number {
  while ((bytes[at] & 0xc0) === 0x80) at--
  return at
}

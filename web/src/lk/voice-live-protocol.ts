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

export function voiceMatchesPlayback(text: string, playback: string): boolean {
  if (!playback) return false
  const words = (value: string) => value.toLowerCase().normalize("NFKD").replace(/\p{Mark}/gu, "").match(/[\p{Letter}\p{Number}]+/gu) ?? []
  const spoken = words(text)
  return spoken.length >= 2 && ` ${words(playback).join(" ")} `.includes(` ${spoken.join(" ")} `)
}

import type { MessageEnvelope, MessagePart, NativeTurnCompletion } from "../types"

type Block = { kind: "reasoning" | "tool" | "content"; parts: MessagePart[] }
export function hasNewLkActivity(previous: MessageEnvelope | undefined, next: MessageEnvelope | undefined): boolean {
  if (!next || previous === next) return false
  if (!previous || next.info.id !== previous.info.id || next.parts.length !== previous.parts.length
    || next.info.error?.data?.message !== previous.info.error?.data?.message
    || next.info.error?.message !== previous.info.error?.message
    || next.info.interrupted !== previous.info.interrupted) return true
  for (let i = 0; i < next.parts.length; i++) {
    const a = previous.parts[i], b = next.parts[i]
    if (a === b) continue
    if (a.id !== b.id || a.text !== b.text || a.state?.status !== b.state?.status
      || a.state?.output !== b.state?.output || a.state?.error !== b.state?.error
      || a.state?.title !== b.state?.title || a.lkTruncated?.bytes !== b.lkTruncated?.bytes) return true
  }
  return false
}

export function splitLkActivity(parts: readonly MessagePart[]): Block[] {
  const blocks: Block[] = []
  for (const part of parts) {
    const kind = part.type === "tool" || part.type === "reasoning" ? part.type : "content"
    const previous = blocks[blocks.length - 1]
    if (kind === "content" && previous?.kind === kind) previous.parts.push(part)
    else blocks.push({ kind, parts: [part] })
  }
  return blocks
}

export type LkTurnStop = { reason: string; error?: string; normalEnd?: boolean }

function explicitStop(value: string): LkTurnStop | undefined {
  const normalized = value.toLowerCase().trim().replace(/[\s-]+/g, "_")
  if (["aborted", "abort", "cancelled", "canceled", "interrupted"].includes(normalized)) return { reason: "cancelled" }
  if (["max_tokens", "max_output_tokens", "length", "token_limit"].includes(normalized)) return { reason: "output limit reached" }
  if (["refusal", "refused", "content_filter", "safety"].includes(normalized)) return { reason: "model refused" }
  if (["error", "failed", "failure"].includes(normalized)) return { reason: "error" }
  return undefined
}

export function lkTurnStop(status: string | undefined, assistants: readonly MessageEnvelope[], parts: readonly MessagePart[],
  error: boolean, hasPrompt: boolean, completion?: NativeTurnCompletion): LkTurnStop | undefined {
  if (completion?.errorMessage) return { reason: "error", error: completion.errorMessage }
  if (completion?.stopReason === "end_turn") {
    return parts.some((part) => part.type === "text" && part.text?.trim())
      ? undefined : { reason: "Finished without a message", normalEnd: true }
  }
  if (completion?.stopReason) return explicitStop(completion.stopReason) ?? {
    reason: /^[a-z0-9_]{1,60}$/i.test(completion.stopReason) ? completion.stopReason.replace(/_/g, " ") : "no final answer"
  }
  if (error) return { reason: "error" }
  const statusStop = explicitStop(status ?? "")
  if (statusStop) return statusStop
  for (let index = assistants.length - 1; index >= 0; index--) {
    const assistant = assistants[index]
    const info = assistant.info as MessageEnvelope["info"] & { stopReason?: string; stop_reason?: string; finish?: string }
    if (info.interrupted) return { reason: "cancelled" }
    const reason = info.stopReason ?? info.stop_reason ?? info.finish
    const stop = typeof reason === "string" ? explicitStop(reason) : undefined
    if (stop) return stop
    if (assistant.parts.some((part) => part.type === "text" && part.text?.trim())) break
  }
  if (!hasPrompt || !["completed", "success", "succeeded", "finished"].includes(status ?? "")) return undefined
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index]
    if (part.type === "text" && part.text?.trim()) return undefined
    if (part.type === "tool" || part.type === "reasoning") break
  }
  return { reason: "no final answer" }
}

export function lkOutputPreview(output: string): string {
  let bytes = 0
  let end = 0
  for (const char of output) {
    const code = char.codePointAt(0)!
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (bytes > 1024) return output.slice(0, end)
    end += char.length
  }
  return output
}

export function lkExitCode(metadata: unknown, output: string): number | undefined {
  const record = metadata as { exitCode?: unknown; exit_code?: unknown } | null | undefined
  const code = record?.exitCode ?? record?.exit_code
  if (typeof code === "number" && Number.isSafeInteger(code)) return code
  const reported = /(?:^|\n)(?:process\s+)?(?:exited with (?:exit )?code|exit code:?)\s+(-?\d+)(?=\s|$)/i.exec(output.slice(-240))
  return reported ? Number(reported[1]) : undefined
}

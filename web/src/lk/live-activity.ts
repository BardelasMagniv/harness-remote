import type { MessageEnvelope, MessagePart, NativeTurnCompletion } from "../types"

type Block = { kind: "reasoning" | "tool" | "content"; parts: MessagePart[] }
type Row = { info: { id: string; role: string }; taskdesk?: { runId?: string }; parts: readonly MessagePart[] }

export function latestLkBlock(rows: readonly Row[], turn: string | undefined) {
  if (!turn) return undefined
  for (let m = rows.length - 1; m >= 0; m--) {
    const row = rows[m]
    if (row.info.role !== "assistant" || row.taskdesk?.runId !== turn) continue
    for (let p = row.parts.length - 1; p >= 0; p--) {
      const part = row.parts[p]
      if (part.type === "tool" || ((part.type === "reasoning" || part.type === "text") && part.text?.trim())) {
        return { message: row.info.id, part: part.id }
      }
    }
  }
  return undefined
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
    reason: /^[a-z0-9_]{1,60}$/i.test(completion.stopReason) ? completion.stopReason.replaceAll("_", " ") : "no final answer"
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

export function lkOutputPreview(output: string, live: boolean, truncated: boolean): string {
  if (truncated) {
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
  if (!live) return output
  // Bound both line count and the work for a single very long line.
  const limit = Math.max(0, output.length - 24_000)
  let lines = 0
  for (let i = output.length - (output.endsWith("\n") ? 2 : 1); i >= limit; i--) {
    if (output.charCodeAt(i) === 10 && ++lines === 200) return `…\n${output.slice(i + 1)}`
  }
  if (!limit) return output
  const lead = output.charCodeAt(limit)
  return `…\n${output.slice(lead >= 0xdc00 && lead <= 0xdfff ? limit + 1 : limit)}`
}

export function lkExitCode(metadata: unknown, output: string): number | undefined {
  const record = metadata as { exitCode?: unknown; exit_code?: unknown } | null | undefined
  const code = record?.exitCode ?? record?.exit_code
  if (typeof code === "number" && Number.isSafeInteger(code)) return code
  const reported = /(?:^|\n)(?:process\s+)?(?:exited with (?:exit )?code|exit code:?)\s+(-?\d+)(?=\s|$)/i.exec(output.slice(-240))
  return reported ? Number(reported[1]) : undefined
}

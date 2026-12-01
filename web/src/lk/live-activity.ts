import type { MessagePart } from "../types"

type Block = { kind: "reasoning" | "tool" | "note" | "content"; parts: MessagePart[] }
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
  let priorText = parts.length - 1
  while (priorText >= 0 && parts[priorText].type !== "reasoning" && parts[priorText].type !== "tool") priorText--
  const blocks: Block[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const kind = part.type === "tool" || part.type === "reasoning" ? part.type : part.type === "text" && i < priorText ? "note" : "content"
    const previous = blocks[blocks.length - 1]
    if (kind === "content" && previous?.kind === kind) previous.parts.push(part)
    else blocks.push({ kind, parts: [part] })
  }
  return blocks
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

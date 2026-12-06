import type { PermissionRequest, QuestionRequest } from "./types"

export type AttentionRequest = { kind: "question"; request: QuestionRequest } | { kind: "permission"; request: PermissionRequest }
export type AttentionResolution = { requestId: string; answeredBy: "cto" | "owner"; answeredAt: number; digest?: string }
export type AttentionReply = boolean | { ok?: boolean; resolution?: AttentionResolution }
export type AttentionOutcome = { state: "answered" | "closed" | "sent"; local?: true; resolution?: AttentionResolution }

export function attentionRequestKey({ kind, request }: AttentionRequest): string {
  return JSON.stringify([request.sessionID, kind, request.id, request.digest])
}

export function matchingAttentionResolution(value: unknown, requestId?: string, digest?: string): AttentionResolution | undefined {
  if (typeof value === "string") {
    try { return matchingAttentionResolution(JSON.parse(value) as unknown, requestId, digest) } catch { return }
  }
  if (!value || typeof value !== "object") return
  if ("resolution" in value) {
    const resolution = value.resolution
    if (!resolution || typeof resolution !== "object") return
    value = resolution
  }
  const receipt = value as Partial<AttentionResolution>
  if (typeof receipt.requestId !== "string" || !receipt.requestId
    || (requestId !== undefined && receipt.requestId !== requestId)
    || (receipt.answeredBy !== "cto" && receipt.answeredBy !== "owner")
    || typeof receipt.answeredAt !== "number" || !Number.isFinite(receipt.answeredAt)
    || receipt.answeredAt <= 0 || receipt.answeredAt > 8.64e15
    || (receipt.digest !== undefined && typeof receipt.digest !== "string")
    || (digest !== undefined && receipt.digest !== digest)) return
  return { requestId: receipt.requestId, answeredBy: receipt.answeredBy, answeredAt: receipt.answeredAt,
    ...(receipt.digest !== undefined ? { digest: receipt.digest } : {}) }
}

export function mergeAttentionOutcome(previous: AttentionOutcome, next: AttentionOutcome): AttentionOutcome {
  // An authoritative winner takes precedence over an observed disappearance; a local owner ack
  // and an owner SSE event can arrive in either order. Neither can overwrite a CTO receipt.
  const resolution = previous.resolution ?? next.resolution
  const local = resolution?.answeredBy !== "cto" && (previous.local || next.local)
  return {
    state: resolution || previous.state === "answered" || next.state === "answered" ? "answered"
      : previous.state === "sent" || next.state === "sent" ? "sent" : "closed",
    ...(resolution ? { resolution } : {}),
    ...(local ? { local } : {})
  }
}

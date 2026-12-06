import {
  attentionRequestKey, matchingAttentionResolution, mergeAttentionOutcome,
  type AttentionOutcome, type AttentionRequest, type AttentionResolution
} from "../attention-decision"
import type { NativeSessionAttentionIndexItem } from "../native-session-attention-index"
import type { HomeAttentionSource } from "./home-data"

export const ATTENTION_RECEIPT_MS = 5 * 60_000

export type InboxReceipt = {
  key: string; sessionID: string; requestID: string; digest?: string; sessionTitle?: string
  kind: AttentionRequest["kind"]; source: HomeAttentionSource
  outcome: AttentionOutcome; observedAt: number
}

export function pendingAttention(item: NativeSessionAttentionIndexItem): AttentionRequest[] {
  return [
    ...item.questions.map((request) => ({ kind: "question" as const, request })),
    ...item.permissions.map((request) => ({ kind: "permission" as const, request }))
  ]
}

export function attentionSource(item: AttentionRequest, approvals: boolean): HomeAttentionSource {
  if (approvals) return "approvals"
  if (item.request.id.startsWith("collab-")) return "terminal"
  if (item.kind === "question" && (item.request.metadata?.kind === "approval"
    || item.request.form?.fields.some(({ key }) => key === "pi_auto_approval"))) return "approval"
  return "agent"
}

export function rememberInboxReceipt(receipts: ReadonlyMap<string, InboxReceipt>, identity: InboxReceipt) {
  const previous = receipts.get(identity.key)
  const receipt = previous ? { ...previous, outcome: mergeAttentionOutcome(previous.outcome, identity.outcome) } : identity
  return new Map(receipts).set(identity.key, receipt)
}

export function inboxReceipt(identity: AttentionRequest, approvals: boolean, outcome: AttentionOutcome, observedAt: number): InboxReceipt {
  const { request, kind } = identity
  return {
    key: attentionRequestKey(identity), sessionID: request.sessionID, requestID: request.id, digest: request.digest,
    sessionTitle: kind === "question" ? request.sessionTitle : undefined,
    source: attentionSource(identity, approvals), kind, outcome, observedAt
  }
}

/** Only an authoritative pending-list read can establish that an unacknowledged card went away. */
export function reconcileInboxReceipts(
  receipts: ReadonlyMap<string, InboxReceipt>,
  before: readonly NativeSessionAttentionIndexItem[],
  after: readonly NativeSessionAttentionIndexItem[],
  approvals: boolean, complete: boolean, now: number
): ReadonlyMap<string, InboxReceipt> {
  if (!complete) return receipts
  const pending = new Set(after.flatMap(pendingAttention).map(attentionRequestKey))
  const next = new Map<string, InboxReceipt>()
  for (const [key, receipt] of receipts) {
    // Retain the tombstone while a stale server response continues to advertise this exact card.
    if (pending.has(key) || now - receipt.observedAt < ATTENTION_RECEIPT_MS) next.set(key, receipt)
  }
  for (const request of before.flatMap(pendingAttention)) {
    const key = attentionRequestKey(request)
    if (!pending.has(key) && !receipts.has(key)) next.set(key, inboxReceipt(request, approvals, { state: "closed" }, now))
  }
  return next
}

export function applyInboxResolution(
  receipts: ReadonlyMap<string, InboxReceipt>, items: readonly NativeSessionAttentionIndexItem[],
  approvals: boolean, sessionID: string, kind: AttentionRequest["kind"], resolution: AttentionResolution, now: number
): ReadonlyMap<string, InboxReceipt> {
  const pending = items.find((item) => item.sessionID === sessionID)
  const candidates = pending ? pendingAttention(pending) : []
  const match = candidates.find(({ kind: candidate, request }) =>
    candidate === kind && matchingAttentionResolution(resolution, request.id, request.digest))
  const previous = [...receipts.values()].find((receipt) => receipt.sessionID === sessionID && receipt.kind === kind
    && matchingAttentionResolution(resolution, receipt.requestID, receipt.digest))
  const outcome = { state: "answered", resolution } as const
  if (match) return rememberInboxReceipt(receipts, inboxReceipt(match, approvals, outcome, now))
  if (previous) return rememberInboxReceipt(receipts, { ...previous, outcome })
  return receipts
}

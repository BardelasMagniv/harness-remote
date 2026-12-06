import assert from "node:assert/strict"
import test from "node:test"
import { attentionRequestKey } from "../attention-decision.ts"
import { ATTENTION_RECEIPT_MS, applyInboxResolution, inboxReceipt, reconcileInboxReceipts, rememberInboxReceipt } from "./attention-receipts.ts"

const id = "acp-shared"
const ask = (sessionID, digest) => ({ kind: "question", request: { id, sessionID, digest, questions: [] } })
const index = (...entries) => entries.map(({ request }) => ({ sessionID: request.sessionID, questions: [request], permissions: [] }))
const first = ask("a", "first")
const second = ask("a", "second")
const other = ask("b", "first")
const cto = { requestId: id, digest: "first", answeredBy: "cto", answeredAt: 50 }
const key = attentionRequestKey(first)

test("a winner can resolve only the exact session and request generation the owner saw", () => {
  const receipts = applyInboxResolution(new Map(), index(first, other), false, "a", "question", cto, 55)
  assert.deepEqual(receipts.get(key)?.outcome, { state: "answered", resolution: cto })
  assert.equal(receipts.has(attentionRequestKey(other)), false)
  const changed = applyInboxResolution(receipts, index(second), false, "a", "question", cto, 60)
  assert.equal(changed.has(attentionRequestKey(second)), false)
  const { digest, ...withoutDigest } = cto
  assert.equal(applyInboxResolution(new Map(), index(second), false, "a", "question", withoutDigest, 70).size, 0)
})

test("a stale card stays invalidated while advertised; the next generation is independently actionable", () => {
  const closed = rememberInboxReceipt(new Map(), inboxReceipt(first, false, { state: "closed" }, 10))
  const longAfter = 10 + ATTENTION_RECEIPT_MS + 1
  const stale = reconcileInboxReceipts(closed, index(first), index(first), false, true, longAfter)
  assert.equal(stale.get(key)?.outcome.state, "closed")
  const changed = reconcileInboxReceipts(stale, index(first), index(second), false, true, longAfter)
  assert.equal(changed.has(key), false)
  assert.equal(changed.has(attentionRequestKey(second)), false)
})

test("a failed refresh cannot close a card, and a later receipt can explain an observed disappearance", () => {
  const unknown = reconcileInboxReceipts(new Map(), index(first), [], false, false, 75)
  assert.equal(unknown.size, 0)
  const closed = reconcileInboxReceipts(unknown, index(first), [], false, true, 80)
  assert.deepEqual(closed.get(key)?.outcome, { state: "closed" })
  const attributed = applyInboxResolution(closed, [], false, "a", "question", cto, 85)
  const duplicate = rememberInboxReceipt(attributed, inboxReceipt(first, false, { state: "answered", local: true }, 90))
  assert.deepEqual(duplicate.get(key)?.outcome, { state: "answered", resolution: cto })
})

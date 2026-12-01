import assert from "node:assert/strict"
import { test } from "node:test"
import { frameMessage, lkPath, parseCompanySummary } from "./unified.ts"

const company = { id: "comp-1", name: "LK", prefix: "LK" }
const agent = { id: "agent-1", name: "CEO", role: "CEO", status: "running", lastActiveAt: "2026-12-01T15:00:00Z", chatRef: "ceo" }
const chat = { agentRef: "ceo", agentName: "CEO", title: "Company planning", updatedAt: "2026-12-01T15:00:00Z", unread: true }
const summary = { company, agents: [agent], chats: [chat], inbox: { count: 2, items: [] }, approvals: { pending: 1 }, spend: { monthCents: 780 } }

test("gate data accepts the expected company and rejects invalid route identities", () => {
  assert.equal(parseCompanySummary(summary)?.company.prefix, "LK")
  assert.equal(parseCompanySummary(summary)?.chats[0].updatedAt, Date.parse(chat.updatedAt))
  assert.equal(parseCompanySummary({ ...summary, company: { ...company, prefix: "../other" } }), null)
  assert.deepEqual(parseCompanySummary({ ...summary, chats: [{ ...chat, agentRef: "x/y" }] })?.chats, [])
})

test("only short same-origin hrefs qualify as frame routes", () => {
  assert.equal(lkPath("/LK/issues?lk-new-task=1"), true)
  for (const path of ["/", "//other.test", "/\\other.test", "https://other.test", "/%5csite", "/LK/\nissues", `/LK/${"x".repeat(512)}`]) assert.equal(lkPath(path), false, path)
})

test("bridge rejects wrong versions, oversized payloads and cross-frame message types", () => {
  assert.deepEqual(frameMessage("paperclip", { type: "lk-route", v: 1, path: "/LK/inbox", title: "Inbox", canGoBack: true }), { type: "lk-route", v: 1, path: "/LK/inbox", title: "Inbox", canGoBack: true })
  assert.equal(frameMessage("paperclip", { type: "lk-ready", v: 2 }), null)
  assert.equal(frameMessage("paperclip", { type: "lk-ready", v: 1, detail: "x".repeat(4096) }), null)
  assert.equal(frameMessage("paperclip", { type: "lk-open-chat", sessionId: "native-1", agent: "omp" }), null)
  assert.equal(frameMessage("team", { type: "lk-route", v: 1, path: "/LK/inbox", title: "Inbox", canGoBack: false }), null)
  assert.equal(frameMessage("team", { type: "lk-open-chat", v: 1, sessionId: "native-1", agent: "codex" })?.type, "lk-open-chat")
})

test("standup accepts only bounded Team snapshot requests and opaque source indices", () => {
  const until = Date.now()
  const start = { type: "lk-standup-request", v: 1, request: "snapshot-1", since: until - 24 * 3600e3, until }
  assert.deepEqual(frameMessage("team", start), start)
  assert.equal(frameMessage("paperclip", start), null)
  assert.equal(frameMessage("team", { ...start, since: until - 8 * 24 * 3600e3 }), null)
  assert.equal(frameMessage("team", { ...start, until: until - 61_000 }), null)
  assert.equal(frameMessage("team", { ...start, request: "https://wrong.invalid" }), null)
  const source = { type: "lk-standup-source", v: 1, request: start.request, ref: 5 }
  assert.deepEqual(frameMessage("team", source), source)
  assert.equal(frameMessage("team", { ...source, ref: 64 }), null)
  assert.equal(frameMessage("team", { ...source, ref: "/LK/issues/LEA-2" }), null)
})

test("native inbox orders board items and rejects non-company and malformed destinations", () => {
  const item = { kind: "approval", id: "approval-1", title: "Approve launch", subtitle: "Pending", updatedAt: 99, path: "/LK/approvals/approval-1", status: "pending" }
  const newer = { kind: "issue", id: "LEA-2", title: item.title, subtitle: item.subtitle, updatedAt: 100, path: "/lk/issues/LEA-2" }
  const parsed = parseCompanySummary({ ...summary, inbox: { count: 5, items: [
    item, newer, { ...item, id: "invalid", path: "/OTHER/approvals/approval-1" },
    { ...item, id: "bad", path: "/LK/%2e%2e/approvals/approval-1" },
    { ...item, id: "wrong", path: "/LK/approvals/approval-1" }
  ] } })
  assert.deepEqual(parsed?.inbox.items, [newer, item])
})

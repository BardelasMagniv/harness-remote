import assert from "node:assert/strict"
import { test } from "node:test"
import { chatTitle, duplicateChatLabels, firstPromptTitle, groupChats, isNeverUsedOmpChat, withPromptTitle } from "./chat-list.ts"

const row = (sessionId, machine, options = {}) => ({
  sessionId, machine, machineId: machine, store: "ax42", backend: "omp", title: "Untitled chat",
  updatedAt: 0, status: "idle", attached: false, ...options
})

test("prefers the live account, remembers alternates, and ranks by shared activity", () => {
  const result = groupChats([
    row("one", "server", { title: "A better title", updatedAt: 50 }),
    row("two", "server", { updatedAt: 40 }),
    row("one", "server-account2", { status: "working", updatedAt: 20 }),
    row("two", "server-account2", { updatedAt: 41 })
  ])
  assert.deepEqual(result.map(({ sessionId, machine, title, updatedAt, accounts }) =>
    [sessionId, machine, title, updatedAt, accounts.map((account) => account.machine)]), [
    ["one", "server-account2", "A better title", 50, ["server-account2", "server"]],
    ["two", "server", "Untitled chat", 41, ["server", "server-account2"]]
  ])
})

test("keeps distinct harness identities and lets pending requests outrank recent activity", () => {
  const result = groupChats([
    row("one", "server", { backend: "codex", updatedAt: 99 }),
    row("one", "server", { status: "needs", updatedAt: 5 }),
    row("one", "server-account2", { attached: true, status: "working", updatedAt: 9 })
  ])
  assert.deepEqual(result.map(({ backend, status, machine }) => [backend, status, machine]), [
    ["omp", "needs", "server"], ["codex", "idle", "server"]
  ])
})

test("uses the first available prompt, never exposes a generic native title", () => {
  assert.equal(chatTitle(" Session 01a2307b ", "Check the\n release"), "Check the release")
  assert.equal(chatTitle("Session 01A2307B-A230-0000-A230-0123456789AB"), "Untitled chat")
  assert.equal(chatTitle("Untitled Session"), "Untitled chat")
  assert.equal(chatTitle("Session notes", "ignored"), "Session notes")
})

test("keeps equal IDs on independent stores separate and lets a machine filter select its route", () => {
  const rows = [
    row("one", "server"),
    row("one", "server-account2"),
    row("one", "company", { store: undefined })
  ]
  assert.deepEqual(groupChats(rows).map((chat) => chat.machine), ["server", "company"])
  assert.equal(groupChats(rows, "server-account2")[0].machine, "server-account2")
})

test("marks only matching non-generic titles, even when session IDs share the UUID prefix", () => {
  const rows = groupChats([
    row("019feed9-a1b2-aaa111", "server", { title: "Same title" }),
    row("019feed9-a1b2-bbb222", "server", { title: " same TITLE " }),
    row("single", "server", { title: "Unique" }),
    row("untitled", "server")
  ])
  assert.deepEqual(rows.map((chat) => duplicateChatLabels(rows).get(chat.key)), ["#aaa111", "#bbb222", undefined, undefined])
})

test("only takes a short title from a known first page and does not title queued prompts", () => {
  const message = (role, text, queued) => ({ info: { role, queued }, parts: [{ type: "text", text }] })
  const messages = [message("assistant", "system context"), message("user", "Not yet sent", true), message("user", `First\n${"a".repeat(75)}`), message("user", "Later")]
  assert.equal(firstPromptTitle({ messages, hasMore: true }), undefined)
  assert.equal(firstPromptTitle({ messages, hasMore: false }), `First ${"a".repeat(53)}…`)
})

test("only flags idle, untitled OMP startup records with matching positive timestamps", () => {
  const candidate = { backend: "omp", directory: "/home/kfir/code/", title: "Session 0123abcd", status: "idle", time: { created: 15, updated: 15 } }
  assert.equal(isNeverUsedOmpChat(candidate), true)
  assert.equal(isNeverUsedOmpChat({ ...candidate, time: { created: 0, updated: 0 } }), false)
  assert.equal(isNeverUsedOmpChat({ ...candidate, time: { created: 15, updated: 16 } }), false)
  assert.equal(isNeverUsedOmpChat({ ...candidate, directory: "/home/kfir/code/BIZnite" }), false)
  assert.equal(isNeverUsedOmpChat({ ...candidate, title: "A real title" }), false)
  assert.equal(isNeverUsedOmpChat({ ...candidate, status: "needs" }), false)
  assert.equal(isNeverUsedOmpChat({ ...candidate, backend: "codex" }), false)
})

test("a shared chat is never unused when any account has evidence of use", () => {
  const rows = [row("one", "server", { neverUsed: true }), row("one", "server-account2", { neverUsed: false })]
  assert.equal(groupChats(rows)[0].neverUsed, false)
  assert.equal(groupChats(rows, "server")[0].neverUsed, false)
  assert.equal(groupChats(rows.slice(0, 1))[0].neverUsed, true)
})

test("learned titles reclassify startup-shaped chats and never replace a custom title", () => {
  const title = "Call the railway MCP tool"
  const [chat] = groupChats([row("one", "server", { routeKey: "route", neverUsed: true })])
  const titles = new Map([["route", title]])
  assert.deepEqual(withPromptTitle(chat, titles), { ...chat, title, neverUsed: false })
  assert.equal(withPromptTitle({ ...chat, title: "Renamed" }, titles).title, "Renamed")
})

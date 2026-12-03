import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { AcpService } from "../src/acp-service.js"
import { AcpPromptEchoFilter } from "../src/acp-prompt-echo-filter.js"
import { OwnerTakeover } from "../src/owner-takeover.js"

test("takeover only accepts born-here owner sessions and the exact unchanged card", () => {
  let now = 50_000
  const policy = new OwnerTakeover(() => now, () => false)
  const raw = { tool: "bash", args: { command: "git status" }, cwd: "/tmp/p" }
  const request = { sessionID: "s", id: "p", kind: "permission", raw }
  assert.equal(policy.observe(request), undefined)
  policy.started("s")
  const first = policy.observe(request)
  raw.args.command = "different"
  const changed = policy.observe(request)
  assert.notEqual(first.digest, changed.digest)
  now += 7_200_000
  assert.equal(policy.warn(changed), false)
  now += 1
  assert.equal(policy.warn(changed), true)
  assert.equal(policy.authorize(first, { decision: "deny" }), false)
  assert.equal(policy.authorize(changed, { decision: "deny" }), false)
  now += 900_000
  assert.equal(policy.authorize(changed, { decision: "approve" }), false)
  assert.equal(policy.authorize(changed, { decision: "deny" }), true)
  policy.activity("s")
  assert.equal(policy.authorize(changed, { decision: "deny" }), false)
  assert.equal(policy.warn(changed), false)
  raw.args.command = "git status"
  const reverted = policy.observe(request)
  assert.notEqual(reverted.digest, first.digest)
  assert.equal(policy.warn(reverted), false)
})

test("a warning cannot be reset, and switch stops the daemon too", () => {
  let now = 50_000
  let stopped = false
  const policy = new OwnerTakeover(() => now, () => stopped)
  policy.started("s")
  const card = policy.observe({ sessionID: "s", id: "q", kind: "question", raw: { question: "Q" } })
  now += 7_200_001
  assert.equal(policy.warn(card), true)
  now += 800_000
  assert.equal(policy.warn(card), true)
  now += 100_000
  assert.equal(policy.authorize(card, { answers: [["yes"]] }), true)
  stopped = true
  assert.equal(policy.authorize(card, { answers: [["yes"]] }), false)
  assert.equal(policy.warn(card), false)
})

test("owner activity while the provider resolves cancels its pending takeover before native write", async () => {
  let now = 50_000
  let enter
  let release
  const entered = new Promise((resolve) => { enter = resolve })
  const wait = new Promise((resolve) => { release = resolve })
  class Adapter extends EventEmitter {
    replies = []
    async start() {}
    async request(method) {
      assert.equal(method, "session/new")
      return { sessionId: "s" }
    }
    async withSession(_session, _cwd, callback) {
      enter()
      await wait
      return callback(this)
    }
    replyPermission(...args) {
      this.replies.push(args)
      return true
    }
  }
  const adapter = new Adapter()
  const service = new AcpService(new AcpPromptEchoFilter(adapter))
  const policy = new OwnerTakeover(() => now, () => false)
  service.enableOwnerTakeover(policy)
  await service.createSession({ directory: process.cwd(), takeoverOwnerActivity: true })
  adapter.emit("permission-request", { id: 1, params: { sessionId: "s", toolCall: { name: "test", rawInput: { path: "file" } } } })
  const [card] = service.takeoverInventory()
  now += 7_200_001
  assert.equal(service.takeoverWarn(card), true)
  now += 900_000
  const pending = service.takeoverAnswer(card, { decision: "deny" })
  await entered
  service.ownerActivity("s")
  release()
  assert.equal(await pending, false)
  assert.deepEqual(adapter.replies, [])
  assert.equal(await service.replyPermission(card.request_id, "reject"), true)
  assert.deepEqual(adapter.replies, [[1, "reject"]])
  assert.equal(await service.takeoverAnswer(card, { decision: "deny" }), false)
})

test("OMP ask uses the native one-reply path; other elicitations are not delegated", async () => {
  let now = 50_000
  class Adapter extends EventEmitter {
    replies = []
    async start() {}
    async request() { return { sessionId: "fixture-omp-ask" } }
    replyQuestion(...args) { this.replies.push(args); return true }
  }
  const adapter = new Adapter()
  const service = new AcpService(new AcpPromptEchoFilter(adapter))
  service.enableOwnerTakeover(new OwnerTakeover(() => now))
  await service.createSession({ directory: process.cwd(), takeoverOwnerActivity: true })
  const { elicitation, toolCall } = JSON.parse(readFileSync(new URL("./fixtures/omp-ask-19.3.0.json", import.meta.url)))
  adapter.emit("question-request", elicitation)
  assert.deepEqual(service.takeoverInventory(), [])
  adapter.emit("notification", {
    method: "session/update", params: { sessionId: "fixture-omp-ask", update: toolCall }
  })
  const [card] = service.takeoverInventory()
  assert.equal(card?.kind, "question")
  now += 7_200_001
  assert.equal(service.takeoverWarn(card), true)
  now += 900_000
  assert.ok(await service.takeoverAnswer(card, { answers: [["Alpha route"]] }))
  assert.equal(await service.takeoverAnswer(card, { answers: [["Beta route"]] }), false)
  assert.equal(service.replyQuestion(card.request_id, null), false)
  assert.equal(adapter.replies.length, 1)
})

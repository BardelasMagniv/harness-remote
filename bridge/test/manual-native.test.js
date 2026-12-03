import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { test } from "node:test"
import { AcpService } from "../src/acp-service.js"
import { AcpPromptEchoFilter } from "../src/acp-prompt-echo-filter.js"
import { ManualTakeover } from "../src/manual-takeover.js"
import { OwnerTakeover } from "../src/owner-takeover.js"

test("manual permission stays deny-only, and owner reply wins a suspended native claim", async () => {
  let onEntry, unblock
  const entered = new Promise((resolve) => { onEntry = resolve })
  const blocked = new Promise((resolve) => { unblock = resolve })
  class Adapter extends EventEmitter {
    replies = []
    async start() {}
    async request(method) {
      assert.equal(method, "session/new")
      return { sessionId: "s" }
    }
    async withSession(_session, _cwd, run) {
      onEntry()
      await blocked
      return run(this)
    }
    replyPermission(...args) {
      this.replies.push(args)
      return true
    }
  }
  const adapter = new Adapter()
  const service = new AcpService(new AcpPromptEchoFilter(adapter))
  const leases = new ManualTakeover({ stopped: () => false, grant: () => Infinity })
  service.enableOwnerTakeover(new OwnerTakeover(), leases)
  try {
    await service.createSession({ directory: process.cwd() })
    const lease = leases.acquire("s", "Assigned task", "fixture", leases.epoch("s"))
    adapter.emit("permission-request", { id: 1, params: { sessionId: "s", toolCall: { name: "test", rawInput: { path: "file" } } } })
    const { pending: [card] } = await service.takeoverObserve("s", () => false)
    assert.equal(card.origin, "manual")
    assert.equal(await service.takeoverAnswer(card, { decision: "approve" }, lease.id), false)
    const first = service.takeoverAnswer(card, { decision: "deny" }, lease.id)
    await entered
    const owner = service.replyPermission(card.request_id, "reject")
    unblock()
    assert.equal(await first, false)
    assert.equal(await owner, true)
    assert.deepEqual(adapter.replies, [[1, "reject"]])
    assert.equal(service.takeoverController("s"), null)
  } finally {
    service.dispose()
  }
})

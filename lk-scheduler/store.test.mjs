import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { ScheduledPrompts } from "./store.mjs"

const scope = { agentId: "codex", sessionId: "isolated" }
const input = { ...scope, clientRequestId: "create-1", directory: "/repo", text: "Original", at: 5000, model: null }

async function fixture(run) {
  const stateDirectory = await mkdtemp(path.join(tmpdir(), "lk-scheduled-prompts-test-"))
  try {
    const receipts = []
    const make = () => new ScheduledPrompts({ stateDirectory, dispatch: async (record) => {
      receipts.push([record.id, record.agentId, record.sessionId, record.text])
      return { status: "accepted" }
    } })
    await run(make, receipts)
  } finally { await rm(stateDirectory, { recursive: true, force: true }) }
}

test("scheduled prompts survive a process restart, preserve their target and dispatch once at the deadline", async () => fixture(async (make, receipts) => {
  const first = make()
  const entry = await first.create(input)
  assert.equal((await first.create(input)).id, entry.id)
  await assert.rejects(first.create({ ...input, text: "different" }), (error) => error.status === 409)
  const restarted = make()
  assert.deepEqual(await restarted.list({ ...scope, sessionId: "different" }), [])
  assert.equal((await restarted.list(scope))[0].at, 5000)
  await restarted.flushDue(4999)
  assert.deepEqual(receipts, [])
  await restarted.flushDue(5000)
  await restarted.flushDue(5001)
  assert.deepEqual(receipts, [[entry.id, "codex", "isolated", "Original"]])
  assert.deepEqual(await make().list(scope), [])
}))

test("an edit can keep its time; cancel and Send now affect only the exact queued prompt", async () => fixture(async (make, receipts) => {
  const service = make()
  const first = await service.create(input)
  const second = await service.create({ ...input, clientRequestId: "create-2", text: "Must not be sent" })
  await assert.rejects(service.edit(first.id, { ...scope, agentId: "deepseek" }, { text: "Wrong" }), (error) => error.status === 404)
  const edited = await service.edit(first.id, scope, { text: "Changed" })
  assert.equal(edited.at, 5000)
  await service.cancel(second.id, scope)
  await service.sendNow(first.id, scope, 1000)
  await make().flushDue(1000)
  assert.deepEqual(receipts, [[first.id, "codex", "isolated", "Changed"]])
}))

import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import test from "node:test"
import { AcpService } from "../src/acp-service.js"
import { createOmpSessionOwnershipProbe } from "../src/omp-session-ownership.js"
import { createBridgeServer } from "../src/server.js"

class FakeAcp extends EventEmitter {
  constructor() {
    super()
    this.requests = []
    this.notifications = []
    this.failLoads = 0
    this.promptCapabilities = { image: false }
  }

  async start() {}

  async listSessions() {
    return [{
      sessionId: "native-1",
      cwd: "/repo",
      title: "Native Session",
      updatedAt: "2026-08-24T10:00:00.000Z"
    }]
  }

  async request(method, params) {
    this.requests.push([method, params])
    if (method === "session/load" || method === "session/resume") {
      if (this.failLoads > 0) {
        this.failLoads -= 1
        throw new Error("session is already active in another writer")
      }
      return {
        configOptions: [{
          id: "model",
          currentValue: "model-a",
          options: [{ value: "model-a", name: "Model A" }]
        }]
      }
    }
    return {}
  }

  notify(method, params) {
    this.notifications.push([method, params])
  }
}

function persistedAssistantMessage() {
  return {
    info: {
      id: "persisted-assistant",
      role: "assistant",
      sessionID: "native-1",
      time: { created: 1 }
    },
    parts: [{ id: "persisted-text", type: "text", text: "Existing native history" }]
  }
}

function journalLoader() {
  const loader = async () => [persistedAssistantMessage()]
  loader.claimOnLoad = false
  return loader
}

function loadRequests(acp) {
  return acp.requests.filter(([method]) => method === "session/load")
}

test("journal observation stays read-only until explicit claim, then prompt reuses the acquired writer", async () => {
  const acp = new FakeAcp()
  const service = new AcpService(acp, { historyLoader: journalLoader() })

  const observed = await service.messages("native-1")
  assert.equal(observed.length, 1)
  assert.equal(loadRequests(acp).length, 0, "reading native journal history must not acquire the ACP writer")
  assert.equal((await service.listSessions())[0].external, true)

  assert.equal(await service.claimSession("native-1"), true)
  assert.equal(loadRequests(acp).length, 1)
  assert.equal((await service.listSessions())[0].external, undefined)

  assert.equal(await service.claimSession("native-1"), true)
  assert.equal(loadRequests(acp).length, 1, "repeated explicit claim must be idempotent")

  await service.prompt("native-1", "Continue in this exact Session")
  assert.equal(loadRequests(acp).length, 1, "the first prompt after claim must not acquire the writer again")
  assert.equal(acp.requests.filter(([method]) => method === "session/prompt").length, 1)
})

test("failed writer acquisition does not leave phantom ownership and can be retried", async () => {
  const acp = new FakeAcp()
  acp.failLoads = 1
  const service = new AcpService(acp, { historyLoader: journalLoader() })

  await service.messages("native-1")
  await assert.rejects(
    () => service.claimSession("native-1"),
    /active in another writer/
  )
  assert.equal(loadRequests(acp).length, 1)
  assert.equal((await service.listSessions())[0].external, true)
  assert.throws(() => service.abort("native-1"), /not active in the app/)

  assert.equal(await service.claimSession("native-1"), true)
  assert.equal(loadRequests(acp).length, 2)
  assert.doesNotThrow(() => service.abort("native-1"))
  assert.deepEqual(acp.notifications.at(-1), ["session/cancel", { sessionId: "native-1" }])
})

test("compatibility adoption never substitutes for a real Session-first writer claim", async () => {
  const acp = new FakeAcp()
  const service = new AcpService(acp, { historyLoader: journalLoader() })

  assert.equal(await service.adoptTaskSession("native-1"), true)
  assert.equal(loadRequests(acp).length, 0)

  assert.equal(await service.claimSession("native-1"), true)
  assert.equal(loadRequests(acp).length, 1, "an adopted Task session must still perform native session/load when explicitly claimed")
})

test("an ACP Session already opened successfully by this daemon can be claimed without a second load", async () => {
  const acp = new FakeAcp()
  const service = new AcpService(acp)

  await service.messages("native-1")
  assert.equal(loadRequests(acp).length, 1)
  assert.equal(await service.claimSession("native-1"), true)
  assert.equal(loadRequests(acp).length, 1)
})

test("claim refuses a native Session that no longer exists", async () => {
  const acp = new FakeAcp()
  acp.listSessions = async () => []
  const service = new AcpService(acp)
  await assert.rejects(() => service.claimSession("missing"), /Harness session not found/)
  assert.equal(loadRequests(acp).length, 0)
})

test("OMP combines native lease evidence and live Collab metadata without requesting control links", async () => {
  const calls = []
  const inspect = createOmpSessionOwnershipProbe("test-omp", { run: async (command, args) => {
    assert.equal(command, "test-omp")
    calls.push(args)
    const body = args[0] === "collab" ? { version: 1, hosts: [
      { sessionId: "prewrite", relayConnected: true },
      { sessionId: "offline", relayConnected: false }
    ] } : { held: ["leased"], unknown: ["unknown"] }
    return { stdout: JSON.stringify(body) }
  } })
  const ids = ["prewrite", "leased", "offline", "unknown", "ordinary", "bad&argument"]
  assert.deepEqual(Object.fromEntries(await inspect(ids)), {
    prewrite: "terminal", leased: "terminal", offline: "available", unknown: "unverified",
    ordinary: "available", "bad&argument": "unverified"
  })
  assert.deepEqual(calls, [
    ["collab", "list", "--json"],
    ["session", "lease", "--json", "--", ...ids.slice(0, -1)]
  ])
})

test("OMP refuses external writers but recognizes its own lease after opening an available Session", async () => {
  const acp = new FakeAcp()
  const historyLoader = journalLoader()
  historyLoader.page = async () => ({ messages: await historyLoader(), before: null, hasMore: false })
  let access = "terminal"
  const service = new AcpService(acp, {
    historyLoader,
    journalPageWhileOwned: false,
    sessionOwnership: async (ids) => new Map(ids.map((id) => [id, access]))
  })
  const id = "native-1"
  assert.deepEqual(Object.fromEntries(await service.sessionWriteAccess([id])), { [id]: "terminal" })
  assert.deepEqual((await service.messagePage(id)).messages, [persistedAssistantMessage()])
  assert.deepEqual(await service.messages(id, true), [persistedAssistantMessage()])
  assert.deepEqual(await service.todos(id), [])
  assert.deepEqual(await service.actions(id), [])
  assert.equal((await service.modes(id)).loaded, false)
  for (const write of [
    () => service.claimSession(id), () => service.prompt(id, "unsafe"),
    () => service.abort(id), () => service.models(id), () => service.setModel(id, "model-a"),
    () => service.modes(id, { load: true }), () => service.setMode(id, "auto"),
    () => service.renameSession(id, "unsafe")
  ]) {
    await assert.rejects(write, { code: "session_view_only", message: /Live in terminal — view only/ })
  }
  assert.deepEqual(acp.requests, [])
  assert.deepEqual(acp.notifications, [])

  access = "unverified"
  await assert.rejects(() => service.claimSession(id), { code: "session_view_only", message: /could not be checked/ })
  assert.deepEqual(acp.requests, [])

  // OMP 19.4 records activation during the open, before any prompt is sent.
  const request = acp.request.bind(acp)
  acp.request = async (method, params) => {
    const result = await request(method, params)
    if (method === "session/load" || method === "session/resume") access = "terminal"
    return result
  }
  access = "available"
  assert.equal(await service.claimSession(id), true)
  assert.deepEqual(acp.requests.map(([method]) => method), ["session/load"])
  assert.equal((await service.sessionWriteAccess([id])).get(id) ?? "available", "available")
  await service.prompt(id, "send now")
  assert.deepEqual(acp.requests.map(([method]) => method), ["session/load", "session/prompt"])
  assert.doesNotThrow(() => service.abort(id))
  assert.deepEqual(acp.notifications.at(-1), ["session/cancel", { sessionId: id }])
  acp.emit("exit")
  access = "terminal"
  await assert.rejects(() => service.prompt(id, "do not send after ACP exit"), { code: "session_view_only" })
  assert.equal((await service.messages(id, true))[0].info.id, "persisted-assistant")
  assert.deepEqual(acp.requests.map(([method]) => method), ["session/load", "session/prompt"])

  // The next adapter may support resume instead of replaying history with load.
  acp.sessionCapabilities = { resume: {} }
  access = "available"
  assert.equal((await service.modes(id, { load: true })).loaded, true)
  assert.deepEqual(acp.requests.map(([method]) => method), ["session/load", "session/prompt", "session/resume"])
  assert.equal((await service.sessionWriteAccess([id])).get(id) ?? "available", "available")
})

test("OMP advertises view-only access on the wire and refuses direct HTTP prompt and abort", async (t) => {
  const acp = new FakeAcp()
  const id = "native-1"
  const server = createBridgeServer({
    config: { backend: "omp", username: "", password: "", corsOrigins: [], roots: [process.cwd()] },
    acp,
    serviceOptions: {
      historyLoader: journalLoader(),
      sessionOwnership: async (ids) => new Map(ids.map((sessionID) => [sessionID, "terminal"]))
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}`
  const listed = await fetch(`${url}/experimental/session`)
  assert.equal(listed.status, 200)
  assert.equal((await listed.json())[0].writeAccess, "terminal")
  const ownership = await fetch(`${url}/session/${id}/ownership`)
  assert.equal(ownership.status, 200)
  assert.deepEqual(await ownership.json(), { writeAccess: "terminal" })
  const transcript = await fetch(`${url}/session/${id}/message?limit=5`)
  assert.equal(transcript.status, 200)
  assert.deepEqual(await transcript.json(), [persistedAssistantMessage()])
  for (const operation of ["prompt_async", "abort"]) {
    const response = await fetch(`${url}/session/${id}/${operation}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parts: [{ type: "text", text: "unsafe" }] })
    })
    assert.equal(response.status, 409)
    assert.equal((await response.json()).code, "session_view_only")
  }
  assert.deepEqual(acp.requests, [])
  assert.deepEqual(acp.notifications, [])
})

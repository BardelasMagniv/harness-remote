import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { createSchedulerServer } from "./server.mjs"

const authorization = `Basic ${Buffer.from("test-owner:fixture-credential").toString("base64")}`
const scope = "?agentId=omp&sessionId=only-this-chat"
const scheduledBody = () => ({ agentId: "omp", sessionId: "only-this-chat", clientRequestId: "one", directory: "/repo", text: "Initial", at: Date.now() + 5 * 60_000, delivery: "queue" })
async function listen(server) {
  const { promise, resolve, reject } = Promise.withResolvers()
  server.once("error", reject).listen(0, "127.0.0.1", resolve)
  await promise
  return server.address().port
}
async function close(server) {
  server.closeAllConnections()
  const { promise, resolve } = Promise.withResolvers()
  server.close(resolve)
  await promise
}

async function fixture(run) {
  const stateDirectory = await mkdtemp(path.join(tmpdir(), "lk-scheduler-http-"))
  const calls = []
  const bridge = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json")
    if (request.headers.authorization !== authorization) return response.writeHead(401).end("{}")
    if (request.url === "/v1/machine") return response.end(JSON.stringify({ agents: [
      { id: "omp", transport: "acp", capabilities: { midTurnPrompt: "queue" } },
      { id: "codex", transport: "acp", capabilities: { midTurnPrompt: "steer" } }
    ] }))
    if (request.method === "POST" && /\/claim$/.test(request.url)) return response.end("{}")
    if (request.method === "POST" && /\/prompt$/.test(request.url)) {
      let raw = ""
      for await (const chunk of request) raw += chunk
      calls.push({ path: request.url, body: JSON.parse(raw) })
      return response.end(JSON.stringify({ status: "accepted" }))
    }
    response.writeHead(404).end("{}")
  })
  let service
  try {
    const upstream = await listen(bridge)
    service = await createSchedulerServer({ stateDirectory, bridges: new Map([["5900", upstream], ["5901", upstream]]) })
    const port = await listen(service)
    const call = (suffix, { method = "GET", body, auth = authorization, machine = "5900" } = {}) => fetch(`http://127.0.0.1:${port}/lk/schedule${suffix}`, {
      method, headers: { "X-LK-Scheduler-Machine": machine, ...(auth ? { authorization: auth } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    await run({ call, calls, stateDirectory })
  } finally {
    if (service) await close(service)
    await close(bridge)
    await rm(stateDirectory, { recursive: true, force: true })
  }
}

test("scheduler authenticates, encrypts credentials, edits the exact chat, and fires once through its native route", async () => fixture(async ({ call, calls, stateDirectory }) => {
  assert.equal((await call("/capabilities", { auth: "" })).status, 401)
  assert.equal((await call("/capabilities", { auth: "Basic ZmFrZTpmYWtl" })).status, 401)
  assert.equal((await call("/capabilities", { machine: "4900" })).status, 400)
  assert.deepEqual(await (await call("/capabilities")).json(), { supported: true })
  assert.equal((await call(scope, { method: "POST", body: { ...scheduledBody(), delivery: "steer" } })).status, 409)
  assert.equal((await call(scope, { method: "POST", body: { ...scheduledBody(), sessionId: "other" } })).status, 400)
  const body = scheduledBody()
  const created = (await (await call(scope, { method: "POST", body })).json()).schedule
  assert.equal(created.text, "Initial")
  assert.equal((await (await call(scope, { method: "POST", body })).json()).schedule.id, created.id)
  const statePath = path.join(stateDirectory, "scheduled-prompts.json")
  const file = await readFile(statePath, "utf8")
  assert.equal((await stat(statePath)).mode & 0o777, 0o600)
  assert.equal((await stat(path.join(stateDirectory, "credential-key"))).mode & 0o777, 0o600)
  assert.ok(!file.includes(authorization) && !file.includes("fixture-credential") && JSON.parse(file).entries[0].credential.tag)
  assert.deepEqual((await (await call(scope, { machine: "5901" })).json()).schedules, [])
  assert.equal((await call(`/${created.id}${scope}`, { method: "PATCH", body: { text: "Edited" } })).status, 200)
  assert.equal((await call(`/${created.id}/send${scope}`, { method: "POST" })).status, 200)
  for (let i = 0; i < 30; i++) {
    if (!(await (await call(scope)).json()).schedules.length) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.deepEqual(calls, [{ path: "/v1/agents/omp/session/only-this-chat/prompt", body: {
    clientRequestId: `lk-scheduled-${created.id}`, directory: "/repo", text: "Edited", model: null
  } }])
  assert.ok(!JSON.parse(await readFile(statePath, "utf8")).entries[0].credential)
  assert.equal((await call(`/${created.id}/send${scope}`, { method: "POST" })).status, 200)
  assert.equal(calls.length, 1)
}))

import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { AcpClient } from "../src/acp-client.js"
import { AcpPromptEchoFilter } from "../src/acp-prompt-echo-filter.js"
import { AcpService } from "../src/acp-service.js"
import { loadOmpAcpMcpServers } from "../src/omp-acp-mcp.js"

const elicitation = { mode: "form", sessionId: "s1", message: "Answer 2 questions", requestedSchema: {
  type: "object", properties: {
    q0: { type: "string", title: "First?", oneOf: [{ const: "A", title: "A" }] },
    q0__other: { type: "string", title: "Other" },
    q1: { type: "array", title: "Second?", items: { anyOf: [{ const: "B", title: "B" }, { const: "C", title: "C" }] } },
    q1__other: { type: "string", title: "Other" }
  }
} }

class FakeAdapter extends EventEmitter {
  pid = 1234
  exitCode = null
  signalCode = null
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  writes = []
  sessions = [{ sessionId: "s1", cwd: "/repo" }]
  stdin = { writable: true, write: (line, callback) => {
    const message = JSON.parse(line)
    this.writes.push(message)
    const responses = { initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
      "session/new": { sessionId: "s1" }, "session/load": {}, "session/resume": {}, "session/list": { sessions: this.sessions } }
    if (Object.hasOwn(responses, message.method)) this.send({ id: message.id, result: responses[message.method] })
    callback?.()
    return true
  } }
  constructor() {
    super()
    this.stdout.setEncoding = this.stderr.setEncoding = () => undefined
  }
  send(frame) { this.stdout.emit("data", `${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`) }
  ask(id) { this.send({ method: "elicitation/create", id, params: elicitation }) }
  tool(update) { this.send({ method: "session/update", params: { sessionId: "s1", update } }) }
  say(text) { this.tool({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }) }
  kill() {
    this.signalCode = "SIGTERM"
    this.stdin.writable = false
    this.emit("exit", null, "SIGTERM")
    this.emit("close")
  }
}

function setup(t, serviceOptions) {
  const child = new FakeAdapter()
  const client = new AcpClient({ formElicitation: true, authenticate: false, spawnProcess: () => child })
  t.after(() => client.close())
  const service = new AcpService(new AcpPromptEchoFilter(client), serviceOptions)
  const events = []
  service.subscribe((event) => events.push(event))
  return { child, service, events, client }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

test("maps native OMP config, respects precedence and disable lists, and leaves auth commands for OMP", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-acp-mcp-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const user = path.join(root, "agent")
  const project = path.join(root, ".omp")
  await Promise.all([mkdir(user), mkdir(project)])
  await Promise.all([
    writeFile(path.join(user, "mcp.json"), JSON.stringify({ disabledServers: ["disabled"], enabledServers: ["force", "disabled"], mcpServers: {
      disabled: { command: "never" }, gone: { command: "global" },
      force: { enabled: false, command: "${NODE}", args: ["run"], env: { TEST: "${SECRET:-default}" } },
      oauth: { type: "http", url: "https://example.test/mcp" },
      invalid: { command: "no", cwd: "/cannot-map" }
    } })),
    writeFile(path.join(project, "mcp.json"), JSON.stringify({ mcpServers: {
      gone: { enabled: false, command: "project" },
      sse: { type: "sse", url: "https://example.test/sse", headers: { Authorization: "!/bin/secret-helper" } }
    } }))
  ])
  const options = { agentDirectory: user, env: { NODE: "/bin/node" } }
  const stdio = { name: "force", command: "/bin/node", args: ["run"], env: [{ name: "TEST", value: "default" }] }
  const oauth = { name: "oauth", type: "http", url: "https://example.test/mcp", headers: [] }
  assert.deepEqual(await loadOmpAcpMcpServers(root, { ...options, allowProject: async () => true }), [stdio, oauth,
    { name: "sse", type: "sse", url: "https://example.test/sse", headers: [{ name: "Authorization", value: "!/bin/secret-helper" }] }])
  assert.deepEqual(await loadOmpAcpMcpServers(root, { ...options, allowProject: async () => false }), [
    { name: "gone", command: "global", args: [], env: [] }, stdio, oauth
  ])
})

test("fills mcp.json placeholders from OMP's own .env, with the process environment taking precedence", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-acp-dotenv-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, "mcp.json"), JSON.stringify({ mcpServers: {
    db: { command: "npx", env: { SUPABASE_ACCESS_TOKEN: "${DB_TOKEN}", REGION: "${REGION}" } }
  } }))
  await writeFile(path.join(root, ".env"), "# OMP secrets\nexport DB_TOKEN=\"from-file\"\nREGION=eu # comment\n")
  const load = (env) => loadOmpAcpMcpServers(root, { agentDirectory: root, env, allowProject: async () => false })
  assert.deepEqual(await load({}), [{ name: "db", command: "npx", args: [], env: [
    { name: "SUPABASE_ACCESS_TOKEN", value: "from-file" }, { name: "REGION", value: "eu" }
  ] }])
  assert.equal((await load({ DB_TOKEN: "from-process" }))[0].env[0].value, "from-process")
})

test("passes MCP options through OMP create, load and journal resume", async (t) => {
  const mcpServers = [{ name: "example", type: "http", url: "https://example.test/mcp", headers: [] }]
  const options = { modelProviderID: "omp", mcpServers: async (cwd) => { assert.equal(cwd, "/repo"); return mcpServers } }
  const created = setup(t, options)
  await created.service.createSession({ directory: "/repo" })
  assert.deepEqual(created.child.writes.find(({ method }) => method === "session/new").params.mcpServers, mcpServers)
  const loaded = setup(t, options)
  await loaded.service.messagePage("s1")
  assert.deepEqual(loaded.child.writes.find(({ method }) => method === "session/load").params.mcpServers, mcpServers)
  const resumed = setup(t, { ...options, journalPageWhileOwned: false, historyLoader: async () => [] })
  await resumed.service.prompt("s1", "hello")
  assert.deepEqual(resumed.child.writes.find(({ method }) => method === "session/resume").params.mcpServers, mcpServers)
  resumed.child.say("hi")
  resumed.child.send({ id: resumed.child.writes.find(({ method }) => method === "session/prompt").id, result: { stopReason: "end_turn" } })
})

test("routes native ask replies, timeout and Stop over ACP and publishes turn outcomes", async (t) => {
  const { child, service, events } = setup(t)
  await service.createSession({ directory: "/repo" })
  assert.deepEqual(child.writes[0].params.clientCapabilities, { elicitation: { form: {} } })
  await service.prompt("s1", "ask me")
  const prompt = child.writes.find(({ method }) => method === "session/prompt")
  child.ask("ask-1")
  const [request] = service.questions("/repo")
  assert.deepEqual(request.questions.map(({ question, custom, multiple }) => [question, custom, multiple]), [
    ["First?", true, false], ["Second?", true, true]
  ])
  assert.equal(service.replyQuestion(request.id, [["my answer"], ["B", "C"]], "/other"), false)
  assert.equal(service.replyQuestion(request.id, [["my answer"], ["B", "C"]], "/repo"), true)
  assert.deepEqual(child.writes.at(-1).result, { action: "accept", content: { q0__other: "my answer", q1: ["B", "C"] } })
  assert.equal(service.replyQuestion(request.id, [["A"], ["B"]], "/repo"), false)
  child.tool({ sessionUpdate: "tool_call", name: "ask", toolCallId: "ask-tool", status: "in_progress" })
  child.ask("ask-2")
  child.tool({ sessionUpdate: "tool_call_update", toolCallId: "ask-tool", status: "completed" })
  assert.deepEqual(child.writes.at(-1).result, { action: "cancel" })
  assert.deepEqual(service.questions("/repo"), [])
  child.send({ id: prompt.id, result: { stopReason: "max_tokens" } })
  await tick()
  assert.deepEqual(events.find(({ turnCompletion }) => turnCompletion).turnCompletion, { stopReason: "max_tokens" })
  await service.prompt("s1", "fail")
  child.send({ id: child.writes.at(-1).id, error: { code: -32603, message: "example error" } })
  await tick()
  assert.deepEqual(events.filter(({ turnCompletion }) => turnCompletion).at(-1).turnCompletion, { errorMessage: "example error" })
  await service.prompt("s1", "stop")
  const stopped = child.writes.at(-1).id
  child.ask("ask-3")
  service.abort("s1")
  assert.deepEqual(child.writes.slice(-2).map(({ method, result }) => method ?? result), ["session/cancel", { action: "cancel" }])
  assert.deepEqual(service.questions("/repo"), [])
  assert.deepEqual(events.filter(({ turnCompletion }) => turnCompletion).at(-1).turnCompletion, { errorMessage: "example error" })
  child.send({ id: stopped, result: { stopReason: "cancelled" } })
  await tick()
  assert.deepEqual(events.filter(({ turnCompletion }) => turnCompletion).at(-1).turnCompletion, { stopReason: "cancelled" })
})

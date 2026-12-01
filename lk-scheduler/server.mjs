import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto"
import { lstat, mkdir, open, readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ScheduledPrompts } from "./store.mjs"

const MACHINE_HEADER = "x-lk-scheduler-machine"
const DEFAULT_BRIDGES = new Map([["5900", 4900], ["5901", 4901], ["5902", 4902]])
const ROUTE = /^\/lk\/schedule(?:\/(capabilities|[a-f0-9-]{36})(\/send)?)?$/
const DAY = 24 * 60 * 60 * 1000

function refusal(status, message) { return Object.assign(new Error(message), { status }) }
function json(response, status, data) {
  if (response.destroyed) return
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(data))
}

async function loadKey(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const state = await lstat(directory)
  if (!state.isDirectory() || (state.mode & 0o077)) throw new Error("Scheduler state directory must be private (0700).")
  const keyFile = path.join(directory, "credential-key")
  try {
    const key = await open(keyFile, "wx", 0o600)
    try { await key.writeFile(randomBytes(32)); await key.sync() }
    finally { await key.close() }
  } catch (error) {
    if (error.code !== "EEXIST") throw error
  }
  const info = await lstat(keyFile)
  if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077)) throw new Error("Scheduler credential key must be a private regular file (0600).")
  const key = await readFile(keyFile)
  if (key.length !== 32) throw new Error("Scheduler credential key is not valid.")
  return key
}

function aad({ machine, owner, agentId, sessionId }) { return JSON.stringify([machine, owner, agentId, sessionId]) }
function seal(key, identity, authorization) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(Buffer.from(aad(identity)))
  const content = Buffer.concat([cipher.update(authorization, "utf8"), cipher.final()])
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), content: content.toString("base64") }
}
function unseal(key, entry) {
  const { iv, tag, content } = entry.credential
  const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"))
  cipher.setAAD(Buffer.from(aad(entry)))
  cipher.setAuthTag(Buffer.from(tag, "base64"))
  return Buffer.concat([cipher.update(Buffer.from(content, "base64")), cipher.final()]).toString("utf8")
}

function authIdentity(key, request, bridges) {
  const machine = request.headers[MACHINE_HEADER]
  const port = bridges.get(machine)
  if (!port) throw refusal(400, "Unknown bridge selector.")
  const basic = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.authorization ?? "")
  if (!basic || basic[1].length > 4096) throw refusal(401, "Bridge credentials are required.")
  const credentials = Buffer.from(basic[1], "base64")
  const colon = credentials.indexOf(58)
  if (colon <= 0) throw refusal(401, "Bridge credentials are required.")
  const owner = createHmac("sha256", key).update(machine).update("\0").update(credentials.subarray(0, colon)).digest("hex")
  return { machine, port, owner, authorization: `Basic ${credentials.toString("base64")}` }
}

async function upstream(port, authorization, pathname, method = "GET", data) {
  return fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers: { authorization, ...(data ? { "content-type": "application/json" } : {}) },
    body: data ? JSON.stringify(data) : undefined, redirect: "error", signal: AbortSignal.timeout(method === "GET" ? 6000 : 45_000)
  })
}

async function snapshot(port, authorization) {
  const response = await upstream(port, authorization, "/v1/machine").catch(() => { throw refusal(503, "The bridge is offline.") })
  if (response.status === 401 || response.status === 403) throw refusal(response.status, "Bridge credentials were rejected.")
  if (!response.ok) throw refusal(503, "The bridge capabilities are unavailable.")
  const data = await response.json().catch(() => null)
  if (!Array.isArray(data?.agents)) throw refusal(503, "The bridge capabilities are unavailable.")
  return data.agents
}

function nativeDelivery(agents, agentId) {
  const agent = agents.find((item) => item.id === agentId && item.transport === "acp")
  const policy = agent?.capabilities?.midTurnPrompt
  return policy === "queue" || policy === "steer" ? policy : null
}

async function dispatch(key, bridges, entry) {
  const port = bridges.get(entry.machine)
  if (!port) throw refusal(400, "Unknown bridge selector.")
  const authorization = unseal(key, entry)
  const agents = await snapshot(port, authorization)
  if (nativeDelivery(agents, entry.agentId) !== entry.delivery) throw refusal(409, "The native delivery policy changed.")
  const route = `/v1/agents/${encodeURIComponent(entry.agentId)}/session/${encodeURIComponent(entry.sessionId)}`
  const claim = await upstream(port, authorization, `${route}/claim`, "POST")
  if (!claim.ok) { await claim.body?.cancel(); throw refusal(409, "The bridge could not claim the chat.") }
  await claim.body?.cancel()
  let answer
  try {
    answer = await upstream(port, authorization, `${route}/prompt`, "POST", {
      clientRequestId: `lk-scheduled-${entry.id}`, directory: entry.directory, text: entry.text,
      model: entry.model, variant: entry.variant
    })
  } catch {
    throw Object.assign(new Error("Prompt delivery could not be confirmed."), { ambiguous: true })
  }
  if (answer.status >= 500) return { status: "uncertain" }
  if (!answer.ok) { await answer.body?.cancel(); throw refusal(409, "The bridge refused the prompt.") }
  return { status: (await answer.json().catch(() => null))?.status }
}

async function readBody(request) {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") throw refusal(415, "Expected JSON.")
  request.setEncoding("utf8")
  let input = ""
  for await (const chunk of request) {
    input += chunk
    if (input.length > 16_000) throw refusal(413, "Schedule is too large.")
  }
  let data
  try { data = JSON.parse(input) } catch { throw refusal(400, "Invalid schedule JSON.") }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw refusal(400, "Expected a schedule object.")
  return data
}

function scopeFor(identity, url, body) {
  const queryAgent = url.searchParams.get("agentId")
  const querySession = url.searchParams.get("sessionId")
  const agentId = body?.agentId ?? queryAgent
  const sessionId = body?.sessionId ?? querySession
  if (typeof agentId !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(agentId) || typeof sessionId !== "string"
    || !sessionId || sessionId === "." || sessionId === ".." || sessionId.length > 256 || /[\x00-\x1f/\\]/.test(sessionId)
    || (queryAgent !== null && queryAgent !== agentId) || (querySession !== null && querySession !== sessionId)) {
    throw refusal(400, "Select a valid agent and chat for this schedule.")
  }
  return { machine: identity.machine, owner: identity.owner, agentId, sessionId }
}

function editData(body, creating) {
  const text = typeof body.text === "string" ? body.text.trim() : ""
  if (!text || text.length > 8000 || text.startsWith("/")) throw refusal(400, "Use a plain-text message of 1–8000 characters.")
  const at = body.at
  if (creating || at !== undefined) {
    const now = Date.now()
    if (!Number.isSafeInteger(at) || at <= now || at > now + DAY + 5000) throw refusal(400, "Choose a time in the next 24 hours.")
  }
  return { text, at }
}

function creationData(body) {
  const { clientRequestId, directory, delivery, model, variant } = body
  if (typeof clientRequestId !== "string" || !/^[A-Za-z0-9_.:-]{1,120}$/.test(clientRequestId)
    || typeof directory !== "string" || !directory || directory.length > 2048 || directory.includes("\0")) throw refusal(400, "Invalid chat or request ID.")
  if (delivery !== "queue" && delivery !== "steer") throw refusal(400, "Choose queue or steer.")
  if (model != null && (typeof model.providerID !== "string" || !model.providerID.trim() || model.providerID.length > 200
    || typeof model.modelID !== "string" || !model.modelID.trim() || model.modelID.length > 300)) throw refusal(400, "Invalid model.")
  if (variant !== undefined && (typeof variant !== "string" || variant.length > 200)) throw refusal(400, "Invalid model variant.")
  return { clientRequestId, directory, delivery, model: model ? { providerID: model.providerID, modelID: model.modelID } : null, variant }
}

export async function createSchedulerServer({ stateDirectory, bridges = DEFAULT_BRIDGES }) {
  const key = await loadKey(stateDirectory)
  const schedules = new ScheduledPrompts({ stateDirectory, dispatch: (entry) => dispatch(key, bridges, entry) })
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost")
      const match = ROUTE.exec(url.pathname)
      if (!match) return json(response, 404, { error: "Unknown route." })
      const identity = authIdentity(key, request, bridges)
      const agents = await snapshot(identity.port, identity.authorization)
      const [, id, send] = match
      const method = request.method
      if (id === "capabilities") {
        return method === "GET" && !send ? json(response, 200, { supported: true }) : json(response, 405, { error: "Method not allowed." })
      }
      if (!id && method === "POST") {
        const body = await readBody(request)
        const scope = scopeFor(identity, url, body)
        const data = creationData(body)
        if (nativeDelivery(agents, scope.agentId) !== data.delivery) throw refusal(409, "This chat does not support the requested delivery mode.")
        const schedule = await schedules.create({ ...scope, ...data, ...editData(body, true), credential: seal(key, scope, identity.authorization) })
        return json(response, 200, { schedule })
      }
      const scope = scopeFor(identity, url)
      if (!id && method === "GET") {
        const delivery = nativeDelivery(agents, scope.agentId)
        return json(response, 200, { supported: delivery !== null, delivery, schedules: await schedules.list(scope) })
      }
      if (id && send && method === "POST") return json(response, 200, { schedule: await schedules.sendNow(id, scope) })
      if (id && !send && method === "PATCH") return json(response, 200, { schedule: await schedules.edit(id, scope, editData(await readBody(request), false)) })
      if (id && !send && method === "DELETE") return json(response, 200, { schedule: await schedules.cancel(id, scope) })
      return json(response, 405, { error: "Method not allowed." })
    } catch (error) {
      if (Number.isSafeInteger(error?.status)) return json(response, error.status, { error: error.message })
      return json(response, 503, { error: "The timed-message service is unavailable." })
    }
  })
  return server.on("listening", () => schedules.start()).on("close", () => schedules.close())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stateDirectory = process.env.LK_SCHEDULER_STATE ?? path.join(homedir(), ".local/state/lk-scheduler")
  const server = await createSchedulerServer({ stateDirectory })
  server.listen(5910, "127.0.0.1", () => console.log("LK scheduled-message service listening on 127.0.0.1:5910"))
  process.once("SIGTERM", () => server.close())
}

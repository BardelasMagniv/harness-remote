import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { chmodSync, existsSync, lstatSync, readFileSync, unlinkSync } from "node:fs"
import { createServer } from "node:http"
import { writeJSON } from "./http-policy.js"

const ID = /^[a-zA-Z0-9_.-]{1,160}$/
const DIGEST = /^[a-f0-9]{64}$/
const WAIT = 7_200_000
const GRACE = 900_000
const validRef = (value) => value && typeof value.session === "string" && ID.test(value.session)
  && typeof value.request_id === "string" && ID.test(value.request_id)
  && typeof value.digest === "string" && DIGEST.test(value.digest)

export class OwnerTakeover {
  #owners = new Map()
  #cards = new Map()
  #answers = []

  constructor(clock = Date.now, stopped = () => false, steady = clock) {
    this.clock = clock
    this.stopped = stopped
    this.steady = steady
  }

  started(sessionID) {
    this.#owners.set(sessionID, { epoch: 0, lastActive: -Infinity })
  }

  ended(sessionID) {
    this.#owners.delete(sessionID)
    for (const [id, card] of this.#cards) {
      if (card.session === sessionID) this.#cards.delete(id)
    }
  }

  activity(sessionID) {
    const owner = this.#owners.get(sessionID)
    if (owner) {
      owner.epoch++
      owner.lastActive = this.steady()
    }
  }

  resolved(id) {
    this.#cards.delete(id)
  }

  observe({ sessionID, id, kind, raw }) {
    const owner = this.#owners.get(sessionID)
    if (!owner || !ID.test(sessionID) || !ID.test(id)) return
    const contentDigest = createHash("sha256").update(JSON.stringify([sessionID, id, kind, raw])).digest("hex")
    let record = this.#cards.get(id)
    if (!record || record.contentDigest !== contentDigest) {
      // A -> B -> A is three card versions, not an excuse to reuse A's warning and grace.
      const digest = createHash("sha256").update(contentDigest).update(randomUUID()).digest("hex")
      record = { session: sessionID, request_id: id, kind, digest, contentDigest, since: this.clock(), born: this.steady(),
        generation: owner.epoch, warned: undefined, warnedClock: undefined, origin: "owner" }
      this.#cards.set(id, record)
    }
    return { session: record.session, request_id: record.request_id, kind: record.kind, digest: record.digest,
      origin: record.origin, waiting_since: Math.floor(record.since / 1000),
      warned_at: record.warnedClock === undefined ? null : Math.floor(record.warnedClock / 1000),
      cancelled: record.generation !== owner.epoch }
  }

  #current(ref) {
    if (!validRef(ref) || this.stopped()) return
    const record = this.#cards.get(ref.request_id)
    const owner = this.#owners.get(ref.session)
    if (record?.session !== ref.session || record.digest !== ref.digest || !owner || owner.epoch !== record.generation
        || this.steady() - owner.lastActive < 60_000
        || this.steady() - record.born <= WAIT) return
    return record
  }

  warn(ref) {
    const record = this.#current(ref)
    if (!record) return false
    record.warned ??= this.steady()
    record.warnedClock ??= this.clock()
    return true
  }

  ready(ref) {
    const record = this.#current(ref)
    return record?.warned !== undefined && this.steady() - record.warned >= GRACE
  }

  authorize(ref, answer) {
    if (!this.ready(ref) || !answer || Object.keys(answer).length !== 1) return false
    const kind = this.#cards.get(ref.request_id).kind
    if (kind === "permission") return answer.decision === "deny"  // Never forward allow/always.
    return Array.isArray(answer.answers) && answer.answers.length <= 12
      && answer.answers.every((row) => Array.isArray(row) && row.length <= 12
        && row.every((value) => typeof value === "string" && value.length <= 512))
  }

  reserve(session) {
    const now = this.steady()
    while (this.#answers[0]?.at <= now - 3_600_000) this.#answers.shift()
    if (this.#answers.length >= 10 || this.#answers.filter((entry) => entry.session === session).length >= 3) return false
    this.#answers.push({ session, at: now })
    return true
  }
}

export function createOwnerTakeoverBinding(service) {
  const machine = process.env.HR_TAKEOVER_MACHINE
  if (!["server", "server-account2"].includes(machine)) return
  const directory = `/run/company-takeover/${machine}`
  const socket = `${directory}/bridge.sock`
  const token = readFileSync(`${directory}/bridge.token`, "utf8").trim()
  if (!DIGEST.test(token)) throw new Error("Invalid scoped takeover credential")
  if (existsSync(socket)) {
    const prior = lstatSync(socket)
    if (!prior.isSocket() || prior.uid !== process.getuid()) throw new Error("Invalid takeover socket preimage")
    unlinkSync(socket)  // The systemd service owns this dedicated per-machine directory.
  }
  const auth = Buffer.from(`Bearer ${token}`)
  const stopped = () => ["killswitch", "ops-deploy-hold", "takeover-off"].some(
    (file) => existsSync(`/etc/company-gateway/${file}`)
  ) || !existsSync("/etc/company-gateway/takeover-enabled")
  const policy = new OwnerTakeover(Date.now, stopped, () => performance.now())
  const server = createServer({ requestTimeout: 4000, headersTimeout: 3000 }, async (request, response) => {
    response.setHeader("Connection", "close")
    response.setHeader("Cache-Control", "no-store")
    const header = Buffer.from(request.headers.authorization ?? "")
    if (header.length !== auth.length || !timingSafeEqual(auth, header)) return writeJSON(response, 401, null)
    if (stopped()) return writeJSON(response, 503, null)
    try {
      if (request.method === "GET" && request.url === "/pending") {
        const items = service.takeoverInventory()
        return writeJSON(response, items.length <= 120 ? 200 : 503,
          items.length <= 120 ? items.map((item) => ({ ...item, machine })) : null)
      }
      if (request.method !== "POST" || !["/warn", "/read", "/answer"].includes(request.url)) {
        return writeJSON(response, 404, null)
      }
      let body = ""
      request.setEncoding("utf8")
      for await (const chunk of request) {
        body += chunk
        if (body.length > 16_384) return writeJSON(response, 413, null)
      }
      const value = JSON.parse(body)
      if (!validRef(value)) return writeJSON(response, 400, null)
      if (request.url === "/read") {
        const packet = service.takeoverRead(value)
        if (packet) packet.pending = packet.pending.map((entry) => ({ ...entry, machine }))
        return writeJSON(response, 200, packet)
      }
      if (request.url === "/warn") return writeJSON(response, 200, service.takeoverWarn(value))
      return writeJSON(response, 200, await service.takeoverAnswer(value, value.answer))
    } catch {
      // Do not log request bodies, bearer material, or an adapter's raw error.
      return writeJSON(response, 503, null)
    }
  })
  server.maxConnections = 8
  server.setTimeout(5000, (connection) => connection.destroy())
  server.on("error", () => process.stderr.write("Scoped founder takeover socket unavailable\n"))
  server.listen(socket, () => chmodSync(socket, 0o660))
  return { policy, close: () => server.close() }
}

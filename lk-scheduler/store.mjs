import { createHash, randomUUID } from "node:crypto"
import { open, readFile, rename, rm } from "node:fs/promises"
import path from "node:path"

const MAX_ACTIVE = 128
const MAX_RECEIPTS = 512
const MAX_PARALLEL = 4
const SAME_CHAT = (entry, scope) => entry.machine === scope.machine && entry.owner === scope.owner
  && entry.agentId === scope.agentId && entry.sessionId === scope.sessionId
const WAITING = (entry) => entry.status === "scheduled" || entry.status === "sending"
const terminal = (entry) => entry.status === "sent" || entry.status === "cancelled"

function scheduleError(status, message) {
  return Object.assign(new Error(message), { status })
}

function view({ id, agentId, sessionId, at, text, status, delivery }) {
  return { id, agentId, sessionId, at, text, status, delivery }
}

/** Persistent timer state; the native prompt ledger owns delivery idempotency, not the UI. */
export class ScheduledPrompts {
  #path
  #pending = Promise.resolve()
  #dispatch
  #records
  #active = new Set()
  #started = false
  #timer

  constructor({ stateDirectory, dispatch }) {
    this.#path = path.join(stateDirectory, "scheduled-prompts.json")
    this.#dispatch = dispatch
  }

  async #load() {
    if (this.#records) return this.#records
    const data = await readFile(this.#path, "utf8").then(JSON.parse, (error) => {
      if (error.code !== "ENOENT") throw error
      return null
    })
    if (data && (data.version !== 1 || !Array.isArray(data.entries))) throw scheduleError(503, "The timed-steer queue is unreadable.")
    return this.#records = data?.entries ?? []
  }

  async #save(entries) {
    const temporary = `${this.#path}.${randomUUID()}.tmp`
    try {
      const output = await open(temporary, "wx", 0o600)
      try { await output.writeFile(JSON.stringify({ version: 1, entries })); await output.sync() }
      finally { await output.close() }
      await rename(temporary, this.#path)
    } finally { await rm(temporary, { force: true }) }
    this.#records = entries
  }

  #serial(work) {
    const done = this.#pending.then(work)
    this.#pending = done.catch(() => undefined)
    return done
  }

  async list(scope) {
    return this.#serial(async () => (await this.#load()).filter((entry) => SAME_CHAT(entry, scope) && !terminal(entry)).sort((a, b) => a.at - b.at).map(view))
  }

  async create(input) {
    const result = await this.#serial(async () => {
      const records = await this.#load()
      const signature = createHash("sha256").update(JSON.stringify({ ...input, credential: undefined })).digest("hex")
      const duplicate = records.find((entry) => SAME_CHAT(entry, input) && entry.clientRequestId === input.clientRequestId)
      if (duplicate) {
        if (duplicate.signature !== signature) throw scheduleError(409, "That request ID already belongs to another schedule.")
        return view(duplicate)
      }
      if (records.filter((entry) => !terminal(entry)).length >= MAX_ACTIVE) throw scheduleError(409, "Cancel an existing schedule before creating another.")
      const entry = { ...input, id: randomUUID(), signature, status: "scheduled" }
      const keepAfter = Math.max(0, records.length - MAX_ACTIVE - MAX_RECEIPTS + 1)
      let trimmed = 0
      await this.#save([...records.filter((row) => !terminal(row) || trimmed++ >= keepAfter), entry])
      return view(entry)
    })
    this.#arm()
    return result
  }

  async #change(id, scope, change) {
    const result = await this.#serial(async () => {
      const records = await this.#load()
      const index = records.findIndex((entry) => entry.id === id && SAME_CHAT(entry, scope))
      const entry = records[index]
      if (!entry) throw scheduleError(404, "Scheduled prompt not found in this chat.")
      const next = change(entry)
      if (next === entry) return view(entry)
      const updated = records.slice()
      updated[index] = next
      await this.#save(updated)
      return view(next)
    })
    this.#arm()
    return result
  }

  edit(id, scope, { text, at }) {
    return this.#change(id, scope, (entry) => {
      if (entry.status !== "scheduled") throw scheduleError(409, "This prompt is no longer editable.")
      return { ...entry, text, at: at ?? entry.at }
    })
  }

  cancel(id, scope) {
    return this.#change(id, scope, (entry) => {
      if (entry.status === "cancelled") return entry
      if (!["scheduled", "failed", "uncertain"].includes(entry.status)) throw scheduleError(409, "This prompt already started delivery.")
      return { ...entry, credential: undefined, text: "", status: "cancelled" }
    })
  }

  sendNow(id, scope, now = Date.now()) {
    return this.#change(id, scope, (entry) => {
      if (entry.status === "sending" || entry.status === "sent") return entry
      if (entry.status !== "scheduled") throw scheduleError(409, "This scheduled prompt is no longer waiting to send.")
      return { ...entry, at: now }
    })
  }

  async flushDue(now = Date.now()) {
    const due = await this.#serial(async () => {
      const records = await this.#load()
      const available = MAX_PARALLEL - this.#active.size
      if (available <= 0) return []
      const due = records.filter((entry) => WAITING(entry) && !this.#active.has(entry.id) && entry.at <= now)
        .sort((a, b) => a.at - b.at).slice(0, available)
      if (!due.length) return due
      const ids = new Set(due.map(({ id }) => id))
      await this.#save(records.map((entry) => ids.has(entry.id) ? { ...entry, status: "sending" } : entry))
      for (const id of ids) this.#active.add(id)
      return due
    })
    this.#arm()
    await Promise.all(due.map(async (entry) => {
      try {
        let status
        try {
          const receipt = await this.#dispatch(entry)
          status = receipt.status === "accepted" ? "sent" : "uncertain"
        } catch (error) {
          status = error?.ambiguous === true ? "uncertain" : "failed"
        }
        await this.#change(entry.id, entry, (current) => ({
          ...current, credential: undefined, text: status === "sent" ? "" : current.text, status
        }))
      } finally { this.#active.delete(entry.id) }
    }))
  }

  #arm() {
    if (!this.#started) return
    void this.#serial(async () => {
      clearTimeout(this.#timer)
      if (!this.#started || this.#active.size >= MAX_PARALLEL) return
      const records = await this.#load()
      let at = Infinity
      for (const entry of records) if (WAITING(entry) && !this.#active.has(entry.id)) at = Math.min(at, entry.at)
      if (!Number.isFinite(at)) return
      this.#timer = setTimeout(() => {
        if (!this.#started) return
        void this.flushDue().then(() => this.#arm(), () => this.#armRetry())
      }, Math.max(0, at - Date.now()))
      this.#timer.unref()
    }).catch(() => this.#armRetry())
  }

  #armRetry() {
    if (!this.#started) return
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.#arm(), 5000)
    this.#timer.unref()
  }

  start() { this.#started = true; this.#arm() }
  close() { this.#started = false; clearTimeout(this.#timer) }
}

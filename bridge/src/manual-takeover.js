import { createHash, randomUUID } from "node:crypto"
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs"

const HOUR = 3_600_000
const MAX_IDLE = 4 * HOUR
const SESSION = /^[A-Za-z0-9_.-]{1,160}$/
const GRANT = /^grant-[a-f0-9]{32}$/
const MAX_SESSIONS = 500
const startedAt = Date.now()

// Synchronous at the native claim: no asynchronous RPC gap between grant validation and dispatch.
// Only the root broker writes these files; an expired, unmounted or missing grant never authorizes.
export function readTakeoverGrant(machine, session, id, reason) {
  if (typeof id !== "string" || !GRANT.test(id)) return null
  let fd
  try {
    fd = openSync(`/run/company-session-takeover-grants/${id}.json`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) || stat.size > 1024) return null
    const grant = JSON.parse(readFileSync(fd, "utf8"))
    return grant.machine === machine && grant.session === session
      && grant.reasonHash === createHash("sha256").update(reason).digest("hex")
      && Number.isSafeInteger(grant.issued) && grant.issued >= startedAt
      && Number.isSafeInteger(grant.ends) ? grant.ends * 1000 : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export class ManualTakeover {
  #leases = new Map()
  #epochs = new Map()
  #promptTimes = new Map()
  #used = new Map()
  #nextEpoch = 0

  constructor({ stopped, grant, steady = () => performance.now(), clock = Date.now }) {
    this.stopped = stopped
    this.grant = grant
    this.steady = steady
    this.clock = clock
  }

  epoch(session) {
    if (!this.#epochs.has(session)) {
      if (this.#epochs.size === MAX_SESSIONS) this.#epochs.delete(this.#epochs.keys().next().value)
      this.#epochs.set(session, ++this.#nextEpoch)
    }
    return this.#epochs.get(session)
  }

  activity(session) {
    this.#epochs.delete(session)
    return this.#leases.delete(session)
  }

  current(session) {
    const lease = this.#leases.get(session)
    if (!lease) return null
    const idle = lease.touched + MAX_IDLE - this.steady()
    const ends = this.stopped() ? null : this.grant(session, lease.grant, lease.reason)
    const now = this.clock()
    if (idle <= 0 || ends === null || ends <= now) {
      this.#leases.delete(session)
      return null
    }
    return { id: lease.id, reason: lease.reason, expiresAt: Math.floor(Math.min(ends, now + idle)) }
  }

  acquire(session, reason, grant, epoch) {
    if (typeof session !== "string" || !SESSION.test(session) || !Number.isSafeInteger(epoch)
      || this.#epochs.get(session) !== epoch || this.stopped() || this.current(session)
      || typeof reason !== "string" || reason.length > 240 || !reason.trim()
      || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(reason)) return null
    for (const id of this.#leases.keys()) this.current(id)
    const ends = this.grant(session, grant, reason.trim())
    if (ends === null || ends <= this.clock() || this.#leases.size === MAX_SESSIONS) return null
    for (const [id, deadline] of this.#used) if (deadline <= this.clock()) this.#used.delete(id)
    if (this.#used.has(grant) || this.#used.size === MAX_SESSIONS) return null
    this.#used.set(grant, ends)
    // Also consumes the prepared epoch: a delayed retry cannot recreate released control.
    this.#epochs.delete(session)
    const lease = { id: randomUUID(), reason: reason.trim(), grant, touched: this.steady() }
    this.#leases.set(session, lease)
    return this.current(session)
  }

  claim(session, id, action) {
    const state = this.current(session)
    if (!state || id !== state.id) return false
    if (action === "prompt") {
      const now = this.steady()
      for (const [key, times] of this.#promptTimes) {
        while (times[0] <= now - HOUR) times.shift()
        if (times.length === 0) this.#promptTimes.delete(key)
      }
      let stamps = this.#promptTimes.get(session)
      if (!stamps) {
        if (this.#promptTimes.size === MAX_SESSIONS) return false
        this.#promptTimes.set(session, stamps = [])
      }
      if (stamps.length >= 30) return false
      stamps.push(now)
    }
    if (action === "release") this.activity(session)
    else this.#leases.get(session).touched = this.steady()
    return true
  }
}

import { execFile } from "node:child_process"
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto"
import { promisify, stripVTControlCharacters } from "node:util"
import { findExecutable } from "./executable-discovery.js"
import { isOmpCollabPrompt } from "./omp-session-history.js"

const exec = promisify(execFile)
const HOST_ID = /^[A-Za-z0-9_-]{1,128}$/
const LINK = /^https:\/\/my\.omp\.sh\/#([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43}|[A-Za-z0-9_-]{64})$/
const POLL_MS = 4_000
const MAX_ROOMS = 8
const MAX_FRAME = 16 * 1024 * 1024
const MAX_RESPONSE = 64 * 1024

function unavailable(message = "The OMP Collab connection is not ready. Try again or use the PC terminal.") {
  return Object.assign(new Error(message), { code: "session_view_only" })
}

// OMP 19.3 Collab v3: JSON sealed with AES-GCM, 12-byte nonce followed by
// ciphertext and a 16-byte tag. The four clear route bytes are zero for a guest.
function send(socket, key, frame) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const data = cipher.update(JSON.stringify(frame), "utf8")
  socket.send(Buffer.concat([Buffer.alloc(4), iv, data, cipher.final(), cipher.getAuthTag()]))
}

function receive(key, data) {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 32 || data.byteLength > MAX_FRAME) return
  const bytes = Buffer.from(data)
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(4, 16))
  decipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16, -16)), decipher.final()]).toString("utf8"))
}

function questionView({ request, id, sessionID }) {
  const options = (request.options ?? []).map((option, i) => {
    const { label, description } = typeof option === "string" ? { label: option } : option
    const selected = request.checkedIndices?.includes(i)
    const localReason = /reject with reason/i.test(label) ? "Enter the reason on the PC terminal" : ""
    return { label, value: label, description: [selected ? "Selected" : "", description, localReason].filter(Boolean).join(" · ") }
  })
  const custom = request.kind === "editor"
  const title = stripVTControlCharacters(request.title)
  const approval = !custom && (request.approval === true || /^(?:Escalated|Auto) Approval(?:\r?\n|$)/.test(title))
  const help = request.selectionMarker === "checkbox" ? "Choose one item to toggle it, or choose Next to continue." : ""
  const question = { question: title, header: help, options, multiple: false, custom }
  return {
    id, sessionID, questions: [question],
    form: { message: "", ...(approval ? { presentation: "terminal-approval" } : {}), fields: [{
      ...question, key: "answer", type: "string", format: custom ? "textarea" : undefined,
      default: custom ? request.prefill : undefined
    }] }
  }
}

function validRequest(request) {
  return Number.isSafeInteger(request?.reqId) && typeof request.title === "string" &&
    (request.kind === "editor" || (request.kind === "select" && Array.isArray(request.options)
      && request.options.length > 0 && request.options.every((value) =>
        typeof value === "string" || typeof value?.label === "string")))
}

export function createOmpTerminalCollab({
  command, allowed, read = exec, connect = (url) => new WebSocket(url), now = Date.now
}) {
  const guests = new Map()
  const questions = new Map()
  const listeners = new Set()
  let hosts = new Map()
  let lastRead = -Infinity
  let reading
  let timer
  let closed = false

  async function cli(args) {
    const executable = command === "omp" ? findExecutable(command) ?? command : command
    const shim = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable)
    const program = shim ? process.env.ComSpec ?? "cmd.exe" : executable
    const argv = shim ? ["/d", "/s", "/c", executable, ...args] : args
    const child = read(program, argv, { timeout: 3_000, maxBuffer: 256 * 1024, windowsHide: true })
    child.child?.stdin?.end()
    return JSON.parse((await child).stdout)
  }

  function emit(type, sessionId, extra = {}) {
    for (const listener of listeners) listener({ type, sessionId, ...extra })
  }

  function removeAsk(ask) {
    if (!questions.delete(ask.id)) return
    ask.guest.asks.delete(ask.request.reqId)
    emit("question.replied", ask.sessionID)
  }

  function closeGuest(guest) {
    if (guests.get(guest.host.sessionId) !== guest) return
    guests.delete(guest.host.sessionId)
    clearTimeout(guest.timer)
    for (const ask of guest.asks.values()) removeAsk(ask)
    try { guest.socket?.close() } catch {}
    guest.ready = false
    guest.finish(false)
    emit("session.updated", guest.host.sessionId)
  }

  function incoming(guest, frame) {
    const sessionID = guest.host.sessionId
    if (frame?.t === "welcome") {
      if (frame.proto !== 3 || frame.header?.id !== sessionID) return closeGuest(guest)
      guest.ready = true
      guest.writable = guest.host.access === "control" && frame.readOnly !== true
      guest.finish(true)
      clearTimeout(guest.timer)
      emit("session.updated", sessionID)
      return
    }
    if (frame?.t === "bye" || (frame?.t === "error" && frame.resync)) return closeGuest(guest)
    if (!guest.ready) return
    if (frame?.t === "ui-request" && guest.writable && validRequest(frame.request) && !guest.asks.has(frame.request.reqId)) {
      const ask = { request: frame.request, id: `collab-${randomUUID()}`, sessionID, guest }
      guest.asks.set(frame.request.reqId, ask)
      questions.set(ask.id, ask)
      emit("question.asked", sessionID)
    } else if (frame?.t === "ui-request-end") {
      const ask = guest.asks.get(frame.reqId)
      if (ask) removeAsk(ask)
    } else if (frame?.t === "entry") {
      const entry = frame.entry
      if (entry?.type !== "message" && !isOmpCollabPrompt(entry)) return
      if (entry.message?.role === "assistant" && guest.stream?.timestamp === entry.message.timestamp) guest.stream = undefined
      emit("message.updated", sessionID)
    } else if (frame?.t === "event") {
      const event = frame.event
      if (event?.type === "agent_start" || event?.type === "agent_end") {
        const phase = event.type === "agent_start" ? "busy" : "idle"
        emit("session.status", sessionID, { status: { type: phase } })
      } else if (event?.type === "message_update" && event.message?.role === "assistant") {
        guest.stream = event.message
        const time = now()
        if (time - guest.lastUpdate >= 350) {
          guest.lastUpdate = time
          emit("message.updated", sessionID)
        }
      }
    }
  }

  function open(host) {
    const previous = guests.get(host.sessionId)
    if (previous) {
      previous.usedAt = now()
      return previous
    }
    if (guests.size >= MAX_ROOMS) {
      let oldest
      for (const guest of guests.values()) {
        if (guest.asks.size || hosts.get(guest.host.sessionId)?.inputRequired) continue
        if (!oldest || guest.usedAt < oldest.usedAt) oldest = guest
      }
      if (!oldest) return undefined
      closeGuest(oldest)
    }
    let finish
    const connection = new Promise((resolve) => { finish = resolve })
    const guest = { host, connection, finish, asks: new Map(), ready: false, lastUpdate: 0, usedAt: now() }
    guests.set(host.sessionId, guest)
    guest.timer = setTimeout(() => closeGuest(guest), 12_000)
    guest.timer.unref?.()
    void (async () => {
      try {
        const result = await cli(["collab", "link", host.instanceId, "--json", ...(host.access === "view" ? ["--view"] : [])])
        if (guests.get(host.sessionId) !== guest) return
        const link = typeof result?.url === "string" && LINK.exec(result.url)
        if (result?.version !== 1 || result.instanceId !== host.instanceId || result.generation !== host.generation ||
          result.access !== host.access || !link || (host.access === "control") !== (link[2].length === 64)) {
          closeGuest(guest)
          return
        }
        const secret = Buffer.from(link[2], "base64url")
        const key = secret.subarray(0, 32)
        const writeToken = host.access === "control" ? secret.subarray(32).toString("base64url") : undefined
        const socket = connect(`wss://my.omp.sh/r/${link[1]}?role=guest`)
        guest.socket = socket
        guest.send = (frame) => {
          if (socket.readyState !== 1) throw unavailable()
          send(socket, key, frame)
        }
        socket.binaryType = "arraybuffer"
        socket.onopen = () => {
          try { guest.send({ t: "hello", proto: 3, name: "LK Chats", writeToken }) }
          catch { closeGuest(guest) }
        }
        socket.onmessage = ({ data }) => {
          if (guests.get(host.sessionId) !== guest) return
          try { incoming(guest, receive(key, data)) } catch { closeGuest(guest) }
        }
        socket.onclose = socket.onerror = () => closeGuest(guest)
      } catch { closeGuest(guest) }
    })()
    return guest
  }

  async function refresh() {
    if (closed || now() - lastRead < POLL_MS) return hosts
    reading ??= (async () => {
      try {
        const result = await cli(["collab", "list", "--json"])
        if (closed) return hosts
        const next = new Map()
        if (result?.version !== 1 || !Array.isArray(result.hosts)) throw unavailable()
        for (const host of result.hosts) {
          if (!host?.relayConnected || !HOST_ID.test(host.instanceId ?? "") ||
            !HOST_ID.test(host.sessionId ?? "") || !Number.isSafeInteger(host.generation) ||
            !["view", "control"].includes(host.access) || typeof host.cwd !== "string" ||
            !(await allowed(host.cwd))) continue
          if (next.has(host.sessionId)) continue
          next.set(host.sessionId, host)
        }
        for (const [id, guest] of guests) {
          const host = next.get(id)
          if (!host || host.instanceId !== guest.host.instanceId || host.generation !== guest.host.generation ||
            host.access !== guest.host.access || (now() - guest.usedAt > 120_000 && !host.inputRequired)) closeGuest(guest)
        }
        for (const id of hosts.keys()) if (!next.has(id)) emit("session.updated", id)
        for (const [id, host] of next) {
          const previous = hosts.get(id)
          if (!previous || previous.generation !== host.generation || previous.busy !== host.busy) emit("session.updated", id)
        }
        hosts = next
        // Add a guest for input only after the real host says a remote answer is pending.
        for (const host of hosts.values()) if (host.inputRequired && host.access === "control") open(host)
      } catch {
        // A failed registry read must not silently keep the previous authority for mutations.
        hosts = new Map()
        for (const guest of guests.values()) closeGuest(guest)
      } finally {
        reading = undefined
        lastRead = now()
      }
      return hosts
    })()
    return reading
  }

  return {
    index: refresh,
    async watch(sessionID) {
      const host = (await refresh()).get(sessionID)
      // Starting the connection never delays reading existing journal history.
      return host && open(host)
    },
    subscribe(listener) {
      listeners.add(listener)
      if (!timer) {
        timer = setInterval(() => void refresh(), POLL_MS)
        timer.unref?.()
        void refresh()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) { clearInterval(timer); timer = undefined }
      }
    },
    async questions(acceptsDirectory) {
      await refresh()
      return [...questions.values()].filter(({ guest }) => acceptsDirectory(guest.host.cwd)).map(questionView)
    },
    async reply(id, answers, acceptsDirectory) {
      await refresh()
      const ask = questions.get(id)
      if (!ask || ask.submitted || !acceptsDirectory(ask.guest.host.cwd)) return false
      let value
      if (answers !== null) {
        const first = answers[0]
        const values = Array.isArray(first) ? first : first?.values
        value = values?.[0] ?? (ask.request.kind === "editor" ? "" : undefined)
        const valid = ask.request.kind === "editor"
          ? typeof value === "string" && value.length <= MAX_RESPONSE
          : ask.request.options.some((option) => (typeof option === "string" ? option : option.label) === value)
        if (!valid || answers.length > 1 || (values?.length ?? 0) > 1) throw unavailable("Choose one of the options offered by the OMP terminal.")
      }
      ask.guest.send({ t: "ui-response", reqId: ask.request.reqId, value })
      ask.submitted = true
      return true
    },
    async control(sessionID, frame) {
      const host = (await refresh()).get(sessionID)
      if (!host || host.access !== "control") throw unavailable()
      const guest = open(host)
      if (!guest || !(await guest.connection) || !guest.ready || !guest.writable) throw unavailable()
      guest.send(frame)
    },
    dispose() {
      closed = true
      clearInterval(timer)
      listeners.clear()
      for (const guest of guests.values()) closeGuest(guest)
    }
  }
}

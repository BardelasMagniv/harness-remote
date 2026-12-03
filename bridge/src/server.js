import http from "node:http"
import { readdir, realpath } from "node:fs/promises"
import path from "node:path"
import { selectableAcpModelValue, splitAcpModelValue } from "./agent-model-catalog.js"
import { AcpPromptEchoFilter } from "./acp-prompt-echo-filter.js"
import { AcpService } from "./acp-service.js"
import { harnessProfile } from "./harness-profiles.js"
import { createClaudeSessionIdleGuard, createLiveStatusProbe, overlayLiveStatus, probeLiveStatuses } from "./live-session-status.js"
import { classifyProjectDirectory, insideRoot, mapBounded } from "./project-catalog.js"
import { createClaudeSessionActivityReader, createClaudeSessionModeReader, createClaudeTranscriptLocator } from "./claude-session-activity.js"
import { allowedOrigin, applyCorsHeaders, matchesCredentials, guardRequestHandler, writeJSON } from "./http-policy.js"
import { createOmpSessionOwnershipProbe } from "./omp-session-ownership.js"
import { ompLiveMessage } from "./omp-session-history.js"
import { createOmpTerminalCollab } from "./omp-terminal-collab.js"
import { createOwnerTakeoverBinding } from "./owner-takeover.js"

const ATTACHMENT_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])
const MAX_ATTACHMENTS = 8
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
const MAX_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024
const MAX_MESSAGE_PAGE = 500

/**
 * Claude's ACP adapter can leave the service bookkeeping flag active after the visible turn has
 * stopped producing protocol traffic. The prompt watchdog itself gives up after 300s, so this
 * reporting grace is deliberately longer: it cannot make a legitimately active Claude turn idle
 * before the transport would already consider that turn stale.
 */
export const CLAUDE_REPORTED_BUSY_STALE_MS = 360_000

/**
 * A turn that has produced nothing for this long gets `quietSince` on its status, so a client can
 * say so and offer Stop instead of spinning silently. The prompt watchdog stretches to two hours
 * while a tool call is open, and a request that hangs inside the harness was seen spinning for an
 * hour and a half. Fifteen minutes is longer than Claude Code lets a foreground command run.
 */
export const QUIET_TURN_MS = 15 * 60_000

/** Add `quietSince` to a busy status whose session/prompt has been silent for QUIET_TURN_MS. */
export function withQuietSince(status, sessionID, pendingRequests, now = Date.now()) {
  if (status?.type !== "busy") return status
  let newestActivity = 0
  for (const pending of Array.isArray(pendingRequests) ? pendingRequests : []) {
    if (pending?.method !== "session/prompt" || pending.sessionID !== sessionID || !Number.isFinite(pending.idleMs)) continue
    newestActivity = Math.max(newestActivity, now - Math.max(0, pending.idleMs))
  }
  if (!newestActivity || now - newestActivity < QUIET_TURN_MS) return status
  return { ...status, quietSince: newestActivity }
}

/**
 * Correct only Claude's public presentation status. Internal AcpService busy state remains untouched
 * because it also protects queueing, transcript merge and cache semantics.
 *
 * The previous version also trusted the bridge's Session activity timestamp. That timestamp is
 * deliberately refreshed by generic session.updated events, including reconciliation work, so a
 * historical Session could look "recent" forever even though Claude had no prompt in flight. For
 * Claude the live transport request is the narrow corroboration signal we actually need: if there is
 * no pending session/prompt, a leftover busy flag is stale presentation state and must read idle.
 *
 * `journalEvidence` is the independent observation read from Claude Code itself (its process
 * registry, or the transcript tail on older builds) for a Session the user runs in a terminal or the
 * desktop app. It is never forced back to idle by the missing session/prompt, because that prompt was
 * never this bridge's to send. A live, corroborated bridge-owned turn still wins over it.
 */
export function corroborateClaudeSessionStatus(status, sessionID, pendingRequests, _lastActivityAt, now = Date.now(), journalEvidence) {
  const external = journalEvidence && (journalEvidence.type === "busy" || journalEvidence.type === "attention" || journalEvidence.type === "listening") ? journalEvidence : undefined
  if (!status || status.type !== "busy") return external ?? status
  const prompts = (Array.isArray(pendingRequests) ? pendingRequests : []).filter(
    (pending) => pending?.method === "session/prompt" && pending.sessionID === sessionID
  )
  if (prompts.length === 0) return external ?? { ...status, type: "idle" }

  let newestProtocolActivity = 0
  for (const pending of prompts) {
    if (!Number.isFinite(pending.idleMs)) continue
    newestProtocolActivity = Math.max(newestProtocolActivity, now - Math.max(0, pending.idleMs))
  }
  if (newestProtocolActivity && now - newestProtocolActivity >= CLAUDE_REPORTED_BUSY_STALE_MS) {
    return external ?? { ...status, type: "idle" }
  }
  return status
}

/** base64 carries 3 bytes per 4 characters, so measure it rather than decoding megabytes to count them. */
function base64ByteLength(value) {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0
  return Math.floor(value.length / 4) * 3 - padding
}

function attachmentPayload(url) {
  const match = typeof url === "string" ? /^data:[^;,]+;base64,(.+)$/s.exec(url) : null
  if (!match) throw new Error("An attachment must be a base64 data URL")
  return match[1]
}

/**
 * Attachments are validated before the prompt reaches the agent: a mime type the harness
 * cannot read, or a payload large enough to stall the turn, is a client mistake worth
 * naming rather than a failure to discover mid-stream.
 */
function parseAttachments(parts) {
  const files = (Array.isArray(parts) ? parts : []).filter((part) => part?.type === "file")
  if (files.length > MAX_ATTACHMENTS) throw new Error(`At most ${MAX_ATTACHMENTS} attachments per prompt`)
  let total = 0
  return files.map((file) => {
    const mime = typeof file.mime === "string" ? file.mime.toLowerCase() : ""
    if (!ATTACHMENT_MIME_TYPES.has(mime)) {
      throw new Error(`Unsupported attachment type ${mime || "unknown"}: accepted types are image/png, image/jpeg, image/webp and image/gif`)
    }
    const data = attachmentPayload(file.url)
    if (base64ByteLength(data) > MAX_ATTACHMENT_BYTES) throw new Error("Each attachment must stay under 5MB")
    total += base64ByteLength(data)
    if (total > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error("Attachments must stay under 15MB in total")
    return { mime, filename: typeof file.filename === "string" ? file.filename : "attachment", data }
  })
}

async function readBody(request) {
  request.setEncoding("utf8")
  let body = ""
  for await (const chunk of request) {
    body += chunk
    if (body.length > 25_000_000) throw new Error("Request body is too large")
  }
  return body ? JSON.parse(body) : {}
}

function writeSSE(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

async function allowedDirectory(candidate, config) {
  const resolved = await realpath(candidate)
  const roots = await Promise.all((config.roots.length ? config.roots : [process.cwd()]).map((root) => realpath(root)))
  if (!roots.some((root) => insideRoot(root, resolved))) {
    throw new Error("Directory is outside the configured --root boundary")
  }
  return resolved
}

function modelWireName(model) {
  if (!model) return undefined
  const modelID = model.modelID ?? model.id
  return model.providerID && modelID ? `${model.providerID}/${modelID}` : undefined
}

function sameListedDirectory(left, right) {
  if (!left || !right) return false
  const normalize = (value) => {
    const resolved = path.resolve(value).replace(/[\\/]+$/, "")
    return process.platform === "win32" ? resolved.toLowerCase() : resolved
  }
  return normalize(left) === normalize(right)
}

function sessionTimestamp(value) {
  const parsed = typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))
    ? Number(value)
    : Date.parse(value ?? "")
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 8.64e15) return 0
  return parsed >= 1_000_000_000 && parsed < 10_000_000_000 ? parsed * 1_000 : parsed
}

function listedSessionView(session, status, activityAt) {
  return {
    id: session.sessionId,
    title: session.title || `Session ${String(session.sessionId).slice(0, 8)}`,
    directory: session.cwd,
    ...(typeof session.parentSessionId === "string" ? { parentID: session.parentSessionId } : {}),
    time: {
      created: sessionTimestamp(session.createdAt ?? session.time?.created),
      updated: activityAt
    },
    summary: { additions: 0, deletions: 0, files: 0 },
    model: undefined,
    status
  }
}

function messageLimit(url) {
  const raw = url.searchParams.get("limit")
  if (raw === null || raw === "") return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new Error("Message limit must be a positive integer")
  return Math.min(value, MAX_MESSAGE_PAGE)
}

/**
 * The app's model API is OpenCode's, which names a model `provider/model`. ACP has no such rule:
 * OMP and PI happen to use that shape, while Claude Code's adapter offers bare ids, `sonnet`,
 * `opus[1m]`. Splitting on "/" and requiring both halves silently dropped every one of them, which
 * is why that backend looked like it exposed no models at all.
 *
 * A bare id is presented under the backend's own name instead, so it reads and behaves like the
 * others, `claude/sonnet`. `AcpService.setModel` puts it back to the id the agent knows.
 */
function providersResponse(models, fallbackProviderID, providerLabels = {}) {
  const providers = new Map()
  const defaults = {}
  const modelOption = { options: models }
  for (const option of models) {
    const value = selectableAcpModelValue(option.value, modelOption, fallbackProviderID)
    const { providerID, modelID } = splitAcpModelValue(value, fallbackProviderID)
    if (!providerID || !modelID) continue
    const provider = providers.get(providerID) ?? { id: providerID, name: providerLabels[providerID] || providerID, models: {} }
    const model = provider.models[modelID] ?? {
      id: modelID,
      name: option.name ?? modelID,
      description: option.description || undefined,
      status: "active"
    }
    if (option.variant) {
      model.variants ??= {}
      model.variants[option.variant] = { value: option.variantValue ?? option.variant }
    }
    provider.models[modelID] = model
    providers.set(providerID, provider)
    if (option.currentValue) defaults[providerID] = modelID
  }
  return { providers: [...providers.values()], default: defaults }
}

export function createBridgeServer({ config, acp, serviceOptions, machineRegistry, liveStatusProbe }) {
  const backend = config.backend ?? "omp"
  const profile = harnessProfile(backend)
  // A paired LK desktop can act as a Collab guest. Generic and fleet daemons do not acquire
  // Collab control, and an unauthenticated embedded runtime may not enable it.
  const terminal = backend === "omp" && process.env.LK_TERMINAL_COLLAB === "1" &&
    config.username && config.password && config.acpCommand
    ? createOmpTerminalCollab({
      command: config.acpCommand,
      allowed: (cwd) => allowedDirectory(cwd, config).then(() => true, () => false)
    })
    : undefined
  // Evidence of turns this bridge is not driving (Codex thread history, Claude process registry).
  // `null` disables it; tests inject their own probe.
  const externalStatusProbe = liveStatusProbe === undefined
    ? createLiveStatusProbe(profile.liveStatusSource)
    : liveStatusProbe ?? undefined
  const serviceAcp = new AcpPromptEchoFilter(acp)
  const lifecycle = profile.sessionLifecycle
  const idleUnloadMs = lifecycle
    ? config.sessionLifecycle?.idleUnloadMs ?? lifecycle.idleUnloadMs ?? 0
    : 0
  const maxLoadedSessions = lifecycle
    ? config.sessionLifecycle?.maxLoadedSessions ?? lifecycle.maxLoadedSessions ?? 0
    : 0
  const canUnloadIdleSession = lifecycle?.idleUnloadGuard === "claude-session-registry"
    ? createClaudeSessionIdleGuard()
    : undefined
  // Claude Code's transcripts answer what its ACP listing gets wrong: when a Session was last used.
  const claudeTranscript = backend === "claude" ? createClaudeTranscriptLocator() : undefined
  const service = new AcpService(serviceAcp, {
    ...serviceOptions,
    sessionOwnership: serviceOptions?.sessionOwnership ?? (backend === "omp" && config.acpCommand && serviceOptions?.historyLoader
      ? createOmpSessionOwnershipProbe(config.acpCommand)
      : undefined),
    // Claude Code's transcript records the permission mode of each turn; its ACP adapter reopens
    // every Session in the default mode, so the transcript says which mode to put back.
    nativeModeReader: serviceOptions?.nativeModeReader
      ?? (claudeTranscript ? createClaudeSessionModeReader({ locate: claudeTranscript }) : undefined),
    idleUnloadMs,
    maxLoadedSessions,
    canUnloadIdleSession,
    closeNativeSessionOnDelete: lifecycle?.closeNativeSessionOnDelete === true,
    requireExistingDirectory: profile.requireExistingDirectory,
    actionProviders: profile.actionProviders,
    preferListedTitles: profile.preferListedTitles,
    nativeRenameCommand: profile.nativeRenameCommand,
    journalPageWhileOwned: profile.journalPageWhileOwned !== false,
    replayAuthoritative: profile.replayAuthoritative === true,
    modelVariantConfigIDs: profile.modelVariantConfigIDs ?? [],
    modelVariantDefaultValues: profile.modelVariantDefaultValues ?? [],
    modelProviderID: profile.id,
    excludedModelValuePrefixes: profile.excludedModelValuePrefixes ?? [],
    inlineModelVariantValues: profile.inlineModelVariantValues ?? [],
    modelProviderOrder: profile.modelProviderOrder ?? [],
    requireAssistantResponse: profile.requireAssistantResponse === true,
    recoverMissingSessionOnPrompt: profile.recoverMissingSessionOnPrompt === true,
    assistantMessageIDsSeparateReplies: profile.assistantMessageIDsSeparateReplies === true,
    midTurnPrompt: profile.capabilities?.midTurnPrompt
  })
  const hiddenSessionIDs = serviceOptions?.hiddenSessionIDs
  const terminalHost = async (id, directory) => {
    if (!terminal || hiddenSessionIDs?.has(id)) return undefined
    const host = (await terminal.index()).get(id)
    if (!host || (directory && !sameListedDirectory(host.cwd, directory)) || (await service.deletedSessionIDs()).has(id)) return undefined
    return host
  }
  // When each Session last had a turn. Claude Code's listing reports the transcript's modification
  // time, which Claude Desktop bumps by just opening a Session, so its transcripts are read instead.
  const historyActivityAt = serviceOptions?.historyLoader?.activityAt
    ?? serviceOptions?.activityAt
    ?? (claudeTranscript ? createClaudeSessionActivityReader({ locate: claudeTranscript }) : undefined)
  const liveSessionActivity = new Map()
  let sseClients = 0
  const unsubscribeActivity = service.subscribe((event) => {
    if (!event?.sessionId) return
    if (event.type === "session.deleted") {
      liveSessionActivity.delete(event.sessionId)
      return
    }
    // `session.updated` and `message.updated` also fire while replaying/reconciling old state.
    // They do not prove that the native conversation had new user activity.
    if (event.type === "session.created") {
      liveSessionActivity.set(event.sessionId, Date.now())
    }
  })
  const publicSessionStatus = (sessionID, fallbackActivityAt = 0, evidence) => {
    const status = service.status(sessionID)
    const pendingRequests = acp.diagnostics?.()?.pendingRequests ?? []
    if (backend !== "claude") return withQuietSince(overlayLiveStatus(status, evidence), sessionID, pendingRequests)
    // A turn Claude started on its own has no session/prompt to corroborate it; it settles itself.
    if (service.hasAdoptedTurn(sessionID)) return overlayLiveStatus(status, evidence)
    const lastActivityAt = Math.max(liveSessionActivity.get(sessionID) ?? 0, Number(fallbackActivityAt) || 0)
    const corroborated = corroborateClaudeSessionStatus(status, sessionID, pendingRequests, lastActivityAt, Date.now(), evidence)
    // The transcript is part of the same presentation: a Session that is reported idle must not keep
    // its Activity sections on Working, which is what correcting the status alone left on screen.
    if (status?.type === "busy" && corroborated.type === "idle") service.settleReportedIdleActivity(sessionID)
    return withQuietSince(corroborated, sessionID, pendingRequests)
  }
  // Bridge-owned busy always wins, so those Sessions need no external evidence. Claude is the
  // exception: its busy flag can be stale and corroboration may demote it, at which point the journal
  // evidence is exactly what decides between idle and a turn the user runs elsewhere.
  const externalEvidence = (sessionIDs) => externalStatusProbe
    ? probeLiveStatuses(externalStatusProbe, backend === "claude"
      ? sessionIDs
      : sessionIDs.filter((sessionID) => service.status(sessionID)?.type !== "busy"))
    : Promise.resolve(new Map())
  const withWriteAccess = async (sessions) => {
    if (backend !== "omp") return sessions
    const states = await service.sessionWriteAccess(sessions.map(({ id }) => id))
    return states.size ? sessions.map((session) => {
      const writeAccess = session.writeAccess ?? states.get(session.id)
      return writeAccess ? { ...session, writeAccess } : session
    }) : sessions
  }
  const listVisibleSessions = async (directory) => {
    let sessions = await service.listSessions(directory)
    // Hidden Sessions are dropped first so no journal is read for a Session nobody will see.
    if (hiddenSessionIDs?.size) sessions = sessions.filter((session) => !hiddenSessionIDs.has(session.id))
    const evidence = await externalEvidence(sessions.map((session) => session.id))
    if (backend === "claude") {
      sessions = sessions.map((session) => ({
        ...session,
        status: publicSessionStatus(session.id, session.time?.updated, evidence.get(session.id))
      }))
    } else if (evidence.size) {
      sessions = sessions.map((session) => evidence.has(session.id)
        ? { ...session, status: overlayLiveStatus(session.status, evidence.get(session.id)) }
        : session)
    }
    return withWriteAccess(sessions)
  }
  // TaskDesk only needs index metadata to render the Sessions list and status counts. Calling
  // AcpService.listSessions here used to restore every persisted transcript snapshot into memory,
  // so merely opening the app could retain gigabytes of historical messages. The experimental
  // global listing and status route deliberately stay on the harness's lightweight session index.
  // Live activity is tracked separately so an active Session still sorts to the top without reading
  // its transcript. Invalid or missing harness timestamps stay at zero instead of pretending to be
  // freshly updated on every poll.
  const listVisibleSessionMetadata = async (directory, cursor, includeIndexMetadata = false) => {
    const [page, deletedSessionIDs, titleOverrides] = await Promise.all([
      typeof acp.listSessionPage === "function"
        ? acp.listSessionPage(cursor)
        : cursor
          ? { sessions: [] }
          : acp.listSessions().then((sessions) => ({ sessions })),
      service.deletedSessionIDs(),
      service.titleOverrides()
    ])
    service.rememberListedSessions(page.sessions)
    const listedSessions = page.sessions
      .filter((session) => !directory || sameListedDirectory(session.cwd, directory))
      .filter((session) => !hiddenSessionIDs?.has(session.sessionId))
      .filter((session) => !deletedSessionIDs.has(session.sessionId))
    const owned = service.ownedSessionIndex(directory)
    const historyUpdatedAtByID = new Map()
    if (includeIndexMetadata && historyActivityAt) {
      await mapBounded(listedSessions, 8, async (session) => {
        try {
          const updatedAt = sessionTimestamp(await historyActivityAt(session.sessionId, session.cwd))
          if (updatedAt) historyUpdatedAtByID.set(session.sessionId, updatedAt)
        } catch {
          // Listing remains available when a provider's history page cannot be read.
        }
      })
    }
    const evidence = await externalEvidence([
      ...listedSessions.map((session) => session.sessionId),
      ...owned.map(({ session }) => session.id)
    ])
    const visible = new Map(
      listedSessions
        .map((session) => {
          const liveUpdatedAt = liveSessionActivity.get(session.sessionId) ?? 0
          const nativeUpdatedAt = historyUpdatedAtByID.get(session.sessionId)
            ?? sessionTimestamp(session.updatedAt ?? session.time?.updated)
          const activityAt = Math.max(liveUpdatedAt, service.lastPromptAt(session.sessionId), nativeUpdatedAt)
          const view = listedSessionView(
            session,
            publicSessionStatus(session.sessionId, activityAt, evidence.get(session.sessionId)),
            activityAt
          )
          return [view.id, titleOverrides.has(view.id) ? { ...view, title: titleOverrides.get(view.id) } : view]
        })
    )

    // PI can create a valid writer Session before its lightweight ACP listing exposes it. Add that
    // missing identity only to page one. A title override, however, must decorate whichever native
    // page contains the Session; otherwise loading its older page would overwrite the title page
    // one already supplied. No transcript snapshot is restored merely to draw either view.
    for (const { session, titleOverride } of owned) {
      if (hiddenSessionIDs?.has(session.id) || deletedSessionIDs.has(session.id)) continue
      const listed = visible.get(session.id)
      if (listed && titleOverride) {
        visible.set(session.id, { ...listed, title: titleOverride })
      } else if (!cursor && !listed) {
        visible.set(session.id, {
          ...session,
          status: publicSessionStatus(session.id, session.time?.updated, evidence.get(session.id))
        })
      }
    }
    if (terminal) {
      const hosts = await terminal.index()
      for (const [id, host] of hosts) {
        if (directory && !sameListedDirectory(host.cwd, directory)) continue
        if (hiddenSessionIDs?.has(id) || deletedSessionIDs.has(id)) continue
        const listed = visible.get(id)
        if (!listed && cursor) continue
        const start = sessionTimestamp(host.startedAt)
        const view = listed ?? listedSessionView({ sessionId: id, cwd: host.cwd, title: host.sessionName, createdAt: start }, { type: "idle" }, start)
        visible.set(id, {
          ...view, status: typeof host.busy === "boolean" ? { type: host.busy ? "busy" : "idle" } : view.status,
          writeAccess: host.access === "control" ? "collab" : "terminal"
        })
      }
    }
    const sessions = [...visible.values()]
    if (!includeIndexMetadata) return { sessions, nextCursor: page.nextCursor }
    // Directory classification is additive metadata on this experimental route. Deduplicate by
    // native cwd and cap filesystem concurrency so a large native index cannot fan out stat calls.
    const directories = [...new Set(sessions.map((session) => session.directory).filter((value) => typeof value === "string" && value))]
    const results = await mapBounded(directories, 8, async (value) => [value, await classifyProjectDirectory(value)])
    const classifications = new Map()
    for (const [value, classification] of results) classifications.set(value, classification)
    return {
      sessions: await withWriteAccess(sessions.map((session) => ({ ...session, projectDirectory: classifications.get(session.directory) ?? { kind: "unknown" } }))),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {})
    }
  }

  const takeover = backend === "omp" ? createOwnerTakeoverBinding(service, {
    list: (cursor) => listVisibleSessionMetadata(undefined, cursor),
    terminalHost,
    hidden: (id) => hiddenSessionIDs?.has(id)
  }) : undefined
  if (takeover) service.enableOwnerTakeover(takeover.policy, takeover.manual)

  const server = http.createServer(guardRequestHandler(async (request, response) => {
    applyCorsHeaders(request, response, config)
    if (request.method === "OPTIONS") {
      response.writeHead(allowedOrigin(request, config) ? 204 : 403)
      response.end()
      return
    }
    if (!matchesCredentials(request, config)) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="Harness Remote Bridge"' })
      response.end()
      return
    }

    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`)
    const directory = url.searchParams.get("directory") || undefined
    const acceptsDirectory = (cwd) => !directory || sameListedDirectory(cwd, directory)
    if (config.logRequests && url.pathname === "/config/providers") process.stderr.write(`[bridge] ${request.method} ${url.pathname}${url.search}\n`)
    try {
      if (request.method === "GET" && (url.pathname === "/v1/machine" || url.pathname === "/global/machine")) {
        if (!machineRegistry) {
          writeJSON(response, 503, { error: "Machine registry is not configured" })
          return
        }
        writeJSON(response, 200, machineRegistry.snapshot())
        return
      }
      if (request.method === "GET" && url.pathname === "/v1/diagnostics") {
        const memory = process.memoryUsage()
        writeJSON(response, 200, {
          pid: process.pid,
          uptimeSeconds: Math.round(process.uptime()),
          memory: {
            rss: memory.rss,
            heapTotal: memory.heapTotal,
            heapUsed: memory.heapUsed,
            external: memory.external,
            arrayBuffers: memory.arrayBuffers
          },
          sseClients,
          service: service.diagnostics()
        })
        return
      }
      if (request.method === "GET" && (url.pathname === "/v1/health" || url.pathname === "/global/health")) {
        await acp.start()
        // A machine daemon exposes several harnesses behind one endpoint. Its ACP primary is an
        // internal routing choice, not the identity of the whole server. Omitting `backend` here
        // prevents legacy connection tests from rejecting OpenCode/PI/OMP/Claude merely because
        // Codex (or another ACP harness) happens to be the daemon primary. Single-backend bridge
        // servers still report their backend exactly as before.
        writeJSON(response, 200, {
          healthy: true,
          ...(machineRegistry ? {} : { backend }),
          version: acp.agentInfo?.version ?? "unknown"
        })
        return
      }
      if (request.method === "GET" && url.pathname === "/v1/capabilities") {
        await acp.start()
        writeJSON(response, 200, { ...profile.capabilities, attachments: Boolean(acp.promptCapabilities?.image) })
        return
      }
      if (request.method === "GET" && (url.pathname === "/v1/events" || url.pathname === "/global/event")) {
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive"
        })
        response.write(": connected\n\n")
        sseClients += 1
        const unsubscribe = service.subscribe((event) => writeSSE(response, event.type, event))
        const unsubscribeTerminal = terminal?.subscribe((event) => {
          if (!hiddenSessionIDs?.has(event.sessionId)) writeSSE(response, event.type, event)
        })
        const heartbeat = setInterval(() => response.write(": ping\n\n"), config.heartbeatMs ?? 10_000)
        heartbeat.unref?.()
        request.on("close", () => {
          clearInterval(heartbeat)
          unsubscribe()
          unsubscribeTerminal?.()
          sseClients = Math.max(0, sseClients - 1)
        })
        return
      }
      if (request.method === "GET" && url.pathname === "/experimental/session") {
        const page = await listVisibleSessionMetadata(directory, url.searchParams.get("cursor") || undefined, true)
        if (page.nextCursor) response.setHeader("x-next-cursor", page.nextCursor)
        writeJSON(response, 200, page.sessions)
        return
      }
      if (request.method === "GET" && (url.pathname === "/v1/sessions" || url.pathname === "/session")) {
        writeJSON(response, 200, await listVisibleSessions(directory))
        return
      }
      if (request.method === "GET" && url.pathname === "/session/status") {
        const page = await listVisibleSessionMetadata(directory)
        const statuses = Object.fromEntries(page.sessions.map((session) => [session.id, session.status]))
        writeJSON(response, 200, statuses)
        return
      }
      if (request.method === "GET" && url.pathname === "/path") {
        const selected = await allowedDirectory(directory ?? config.roots[0] ?? process.cwd(), config)
        writeJSON(response, 200, { home: selected, state: "", config: "", worktree: selected, directory: selected })
        return
      }
      if (request.method === "GET" && url.pathname === "/permission") {
        writeJSON(response, 200, service.permissions(directory))
        return
      }
      const permissionReply = /^\/permission\/(acp-[^/]+)\/reply$/.exec(url.pathname)
      if (request.method === "POST" && permissionReply) {
        const body = await readBody(request)
        if (!["once", "always", "reject"].includes(body.reply)) throw new Error("Invalid permission reply")
        writeJSON(response, 200, await service.replyPermission(permissionReply[1], body.reply, directory))
        return
      }
      if (request.method === "GET" && url.pathname === "/question" && backend === "omp") {
        const native = service.questions(directory)
        const terminalQuestions = await terminal?.questions(acceptsDirectory) ?? []
        const deleted = terminalQuestions.length ? await service.deletedSessionIDs() : undefined
        writeJSON(response, 200, [...native, ...terminalQuestions.filter(({ sessionID }) => !hiddenSessionIDs?.has(sessionID) && !deleted?.has(sessionID))])
        return
      }
      const questionReply = /^\/question\/((?:acp|collab)-[^/]+)\/(reply|reject)$/.exec(url.pathname)
      if (request.method === "POST" && questionReply && backend === "omp") {
        const answers = questionReply[2] === "reject" ? null : (await readBody(request)).answers
        if (questionReply[2] === "reply" && !Array.isArray(answers)) throw new Error("Invalid question answers")
        const id = questionReply[1]
        if (id.startsWith("collab-")) {
          const pending = (await terminal?.questions(acceptsDirectory))?.find((question) => question.id === id)
          const host = pending && await terminalHost(pending.sessionID, directory)
          writeJSON(response, 200, Boolean(host && await terminal.reply(id, answers, acceptsDirectory)))
        } else {
          writeJSON(response, 200, service.replyQuestion(id, answers, directory))
        }
        return
      }
      if (request.method === "GET" && url.pathname === "/file") {
        const selected = await allowedDirectory(url.searchParams.get("path") ?? config.roots[0] ?? process.cwd(), config)
        const entries = await readdir(selected, { withFileTypes: true })
        writeJSON(response, 200, entries.map((entry) => ({
          name: entry.name,
          path: path.join(selected, entry.name),
          absolute: path.join(selected, entry.name),
          type: entry.isDirectory() ? "directory" : "file",
          ignored: false
        })))
        return
      }
      if (request.method === "POST" && url.pathname === "/session") {
        const body = await readBody(request)
        const selected = await allowedDirectory(directory ?? config.roots[0] ?? process.cwd(), config)
        const created = await service.createSession({ directory: selected, title: body.title, model: modelWireName(body.model),
          takeoverOwnerActivity: body.takeoverOwnerActivity === true })
        writeJSON(response, 200, created)
        return
      }

      const sessionMatch = /^\/session\/([^/]+)(?:\/(message|prompt_async|abort|todo|diff|action|command|queue|mode|ownership|takeover-activity|takeover-back)(?:\/([^/]+))?)?$/.exec(url.pathname)
      if (sessionMatch) {
        const [, sessionID, operation, actionID] = sessionMatch
        if (operation === "takeover-activity" && request.method === "POST" && !actionID) {
          service.ownerPresence(sessionID)
          writeJSON(response, 200, { answeredAt: service.takeoverReceipt(sessionID),
            controller: service.takeoverController(sessionID) })
          return
        }
        if (operation === "takeover-back" && request.method === "POST" && !actionID && takeover) {
          service.ownerActivity(sessionID)
          writeJSON(response, 200, { controller: null })
          return
        }
        if (request.method === "POST" || request.method === "PATCH" || request.method === "DELETE") {
          service.ownerActivity(sessionID)
        }
        if (request.method === "GET" && operation === "ownership" && !actionID && backend === "omp") {
          const host = await terminalHost(sessionID, directory)
          if (host) {
            void terminal.watch(sessionID)
            writeJSON(response, 200, { writeAccess: host.access === "control" ? "collab" : "terminal" })
            return
          }
          const access = await service.sessionWriteAccess([sessionID])
          writeJSON(response, 200, { writeAccess: access.get(sessionID) ?? "available" })
          return
        }
        if (request.method === "PATCH" && !operation) {
          const body = await readBody(request)
          writeJSON(response, 200, await service.renameSession(sessionID, typeof body.title === "string" ? body.title : ""))
          return
        }
        if (request.method === "DELETE" && !operation) {
          await service.deleteSession(sessionID)
          writeJSON(response, 200, true)
          return
        }
        if (request.method === "GET" && operation === "message") {
          const limit = messageLimit(url)
          // TaskDesk used to ask for the latest message of 18 sessions every four seconds. On ACP
          // those reads materialise complete harness journals before slicing, so one tiny preview
          // could cost an entire transcript. In daemon mode previews are intentionally omitted until
          // the session index carries its own lightweight preview field. The UI already falls back
          // to directory/summary metadata, and opening the session still loads the real transcript.
          if (machineRegistry && limit === 1 && url.searchParams.get("refresh") !== "1") {
            writeJSON(response, 200, [])
            return
          }
          if (limit !== undefined || url.searchParams.has("before")) {
            const before = url.searchParams.get("before") || undefined
            const page = await service.messagePage(sessionID, {
              limit: limit ?? 100,
              before,
              refresh: url.searchParams.get("refresh") === "1"
            })
            if (page.before) response.setHeader("X-Next-Cursor", page.before)
            response.setHeader("X-Has-More", page.hasMore ? "1" : "0")
            if (page.model) response.setHeader("X-Session-Model", encodeURIComponent(JSON.stringify(page.model)))
            const guest = !before && await terminalHost(sessionID, directory) ? await terminal.watch(sessionID) : undefined
            writeJSON(response, 200, guest?.stream ? ompLiveMessage(page.messages, guest.stream, sessionID) : page.messages)
            return
          }
          const messages = await service.messages(sessionID, url.searchParams.get("refresh") === "1")
          const guest = await terminalHost(sessionID, directory) ? await terminal.watch(sessionID) : undefined
          writeJSON(response, 200, guest?.stream ? ompLiveMessage(messages, guest.stream, sessionID) : messages)
          return
        }
        // A harness declared without session modes answers from its profile: opening its Session
        // over ACP only to find none costs a reload and, for PI, can crash the adapter's replay.
        const sessionModesSupported = profile.capabilities?.sessionModes !== false
        if (request.method === "GET" && operation === "mode" && !actionID) {
          writeJSON(response, 200, sessionModesSupported
            ? await service.modes(sessionID, { load: url.searchParams.get("load") === "1" })
            : { loaded: true, modes: [] })
          return
        }
        if (request.method === "POST" && operation === "mode" && !actionID) {
          if (!sessionModesSupported) throw new Error("This harness does not offer session modes")
          const body = await readBody(request)
          if (typeof body.modeId !== "string" || !body.modeId) throw new Error("A mode id is required")
          writeJSON(response, 200, await service.setMode(sessionID, body.modeId))
          return
        }
        if (request.method === "GET" && operation === "todo") {
          writeJSON(response, 200, await service.todos(sessionID))
          return
        }
        if (request.method === "GET" && operation === "diff") {
          writeJSON(response, 200, [])
          return
        }
        if (request.method === "GET" && operation === "action" && !actionID) {
          writeJSON(response, 200, await service.actions(sessionID))
          return
        }
        if (request.method === "POST" && operation === "action" && actionID) {
          writeJSON(response, 200, await service.invokeAction(sessionID, actionID))
          return
        }
        if (request.method === "POST" && operation === "prompt_async") {
          const body = await readBody(request)
          const text = body.parts?.find((part) => part.type === "text")?.text ?? ""
          const attachments = parseAttachments(body.parts)
          if (!text && !attachments.length) throw new Error("A text prompt is required")
          if (await terminalHost(sessionID, directory)) {
            if (text.trimStart().startsWith("/")) throw new Error("Run OMP slash commands on the PC terminal.")
            const images = attachments.map(({ mime, data }) => ({ type: "image", mimeType: mime, data }))
            await terminal.control(sessionID, { t: "prompt", text, ...(images.length ? { images } : {}) })
          } else {
            await service.prompt(sessionID, text, modelWireName(body.model), attachments)
          }
          writeJSON(response, 200, true)
          return
        }
        if (request.method === "POST" && operation === "command") {
          if (await terminalHost(sessionID, directory)) throw new Error("Run OMP slash commands on the PC terminal.")
          const body = await readBody(request)
          if (typeof body.command !== "string" || !body.command) throw new Error("A command name is required")
          const argumentsText = typeof body.arguments === "string" ? body.arguments.trim() : ""
          const text = argumentsText ? `/${body.command} ${argumentsText}` : `/${body.command}`
          await service.prompt(sessionID, text, modelWireName(body.model))
          writeJSON(response, 200, true)
          return
        }
        if (request.method === "DELETE" && operation === "queue" && actionID) {
          // One prompt waiting behind the running turn is withdrawn; the turn itself keeps running.
          writeJSON(response, 200, { removed: service.unqueue(sessionID, decodeURIComponent(actionID)) })
          return
        }
        if (request.method === "POST" && operation === "abort") {
          if (await terminalHost(sessionID, directory)) await terminal.control(sessionID, { t: "abort" })
          else await service.abort(sessionID)
          writeJSON(response, 200, true)
          return
        }
      }
      if (request.method === "GET" && url.pathname === "/command") {
        writeJSON(response, 200, await service.commands(url.searchParams.get("sessionID") ?? undefined))
        return
      }
      if (request.method === "GET" && url.pathname === "/agent") {
        writeJSON(response, 200, [])
        return
      }
      if (request.method === "GET" && url.pathname === "/config/providers") {
        const sessionID = url.searchParams.get("sessionID")
        if (!sessionID) {
          writeJSON(response, 200, { providers: [], default: {} })
          return
        }
        writeJSON(response, 200, providersResponse(await service.models(sessionID), backend, profile.modelProviderLabels))
        return
      }
      writeJSON(response, 404, { error: "Not found" })
    } catch (error) {
      writeJSON(response, error?.code === "session_view_only" ? 409 : 400, {
        error: error instanceof Error ? error.message : "Request failed",
        ...(error?.code === "session_view_only" ? { code: error.code } : {})
      })
    }
  }))
  server.on("close", unsubscribeActivity)
  if (takeover) server.on("close", takeover.close)
  server.on("close", () => terminal?.dispose())
  server.on("close", () => service.dispose())
  // The machine task launcher must use this exact service so task-created ACP sessions retain
  // their title, prompt, live messages, and ownership when the user switches harnesses.
  server.acpService = service
  if (terminal) server.terminalSession = {
    binding: terminalHost,
    control: (id, frame) => terminal.control(id, frame)
  }
  return server
}

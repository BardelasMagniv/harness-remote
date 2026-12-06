import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react"
import { selectedNativeSessionFromKey, syncVisibleNativeSession } from "../background-attention"
import { subscribeDesktopAttentionActivation } from "../desktopBridge"
import { LK_OWNER_ALERT_TARGET } from "../../electron/ipc-contract"
import { api } from "../api"
import { attentionRequestKey } from "../attention-decision"
import { loadNotificationPreferences, notificationKindEnabled, notificationPlatform, useNotificationPreferences } from "../notification-preferences"
import { SessionOutcomeTracker, type SessionOutcome } from "../session-outcome-tracker"
import { showSessionNotification, subscribeWebNotificationActivation, windowIsInFront } from "../user-notifications"
import { useTranslator } from "../useTranslator"
import { subscribeAndroidAttentionActivation, type AndroidAttentionActivation } from "../native-session-attention-android"
import { discoverAgentNativeSessionPage, nativeSessionConfig, nativeSessionSurfaceTarget, type NativeSessionSurfaceTarget } from "../native-session-discovery"
import { loadNativeSessionAttentionIndex, type NativeSessionAttentionIndex, type NativeSessionAttentionIndexItem } from "../native-session-attention-index"
import { startNativeSessionAttentionLiveRefresh, type NativeSessionAttentionLiveTarget } from "../native-session-attention-live"
import { desktopAttentionNotification, type NativeSessionAttentionNotificationContext } from "../native-session-attention-notification-presentation"
import {
  EMPTY_NATIVE_SESSION_ATTENTION_NOTIFICATION_STATE,
  reconcileNativeSessionAttentionNotifications,
  type NativeSessionAttentionNotificationEvent,
  type NativeSessionAttentionNotificationState
} from "../native-session-attention-notifications"
import type { MachineAgentHost, PermissionRequest, ServerConfig } from "../types"
import type { LkPendingRow } from "../lk/chat-list-view"
import { HOME_REFRESH_MS, type HomeAttention } from "../lk/home-data"
import {
  applyInboxResolution, ATTENTION_RECEIPT_MS, attentionSource, inboxReceipt,
  pendingAttention, reconcileInboxReceipts, rememberInboxReceipt, type InboxReceipt
} from "../lk/attention-receipts"
import { ctoNotificationSource, muteCtoNotification, type CtoNotificationSource } from "../lk/cto-notifications"
import { NativeSessionHome as NativeSessionHomeBase } from "./native-session-home-base"
import "../native-session-attention-inbox.css"

type BaseProps = ComponentProps<typeof NativeSessionHomeBase>
type Props = Omit<BaseProps, "attentionSessionKeys" | "onAttentionKeysChange" | "lkPendingRows" | "lkAttentionError">

type AttentionTarget = NativeSessionAttentionLiveTarget & {
  machineID: string
  machineName: string
  notificationSource?: CtoNotificationSource
}

type AttentionScope = {
  target: AttentionTarget
  index: NativeSessionAttentionIndex
  receipts: ReadonlyMap<string, InboxReceipt>
}

type InboxEntry = {
  target: AttentionTarget
  item: NativeSessionAttentionIndexItem
  complete: boolean
}

export type AttentionInboxCounts = {
  authorization: number
  recoverable: number
  rejected: number
  total: number
}

const ATTENTION_FALLBACK_MS = 30_000
const NOTIFICATION_CONTEXT_MAX_PAGES = 4
// Desktop and web read every harness's Session status list this often to notice a finished turn.
// Android does the same in its native service and is not polled from here.
const OUTCOME_POLL_MS = 5_000

function supportsAttention(agent: MachineAgentHost): boolean {
  return agent.state === "available"
    && (agent.capabilities.questions === true || agent.capabilities.permissions === true)
}

function targetKey(machineID: string, agentID: string): string {
  return `${machineID}\u0000${agentID}`
}

function sameAttentionTarget(left: AttentionTarget, right: AttentionTarget) {
  const a = left.baseConfig
  const b = right.baseConfig
  return left.key === right.key && left.machineID === right.machineID && left.agent.processID === right.agent.processID
    && a.host === b.host && a.port === b.port && a.username === b.username && a.password === b.password
    && a.backend === b.backend && a.agentId === b.agentId
}

function sessionKey(target: AttentionTarget, sessionID: string): string {
  return `${target.machineID}:${target.agent.id}:${sessionID}`
}

function shortSessionID(value: string): string {
  return value.length <= 18 ? value : `${value.slice(0, 10)}…${value.slice(-5)}`
}

function permissionReason(permission: PermissionRequest | undefined): string | undefined {
  const metadata = permission?.metadata
  if (!metadata) return undefined
  for (const key of ["reason", "description", "message"]) {
    const value = metadata[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

function entrySummary(item: NativeSessionAttentionIndexItem): string {
  const permission = item.permissions[0]
  if (permission) {
    const reason = permissionReason(permission)
    const scope = permission.patterns?.[0]
    return [permission.permission, reason, scope].filter(Boolean).join(" · ") || "Permission requested"
  }
  const question = item.questions[0]?.questions?.[0]
  return question?.question || question?.header || "The coding agent is waiting for your input."
}

function attentionRank(item: NativeSessionAttentionIndexItem): number {
  switch (item.attention.kind) {
    case "authorization": return 0
    case "rejected": return 1
    case "recoverable": return 2
    default: return 3
  }
}

function attentionPresentation(item: NativeSessionAttentionIndexItem): {
  className: "authorization" | "recoverable" | "rejected"
  label: string
  consequence?: string
} {
  if (item.attention.kind === "authorization") {
    return {
      className: "authorization",
      label: "Authorization required",
      consequence: "If you do nothing, this request stays blocked."
    }
  }
  if (item.attention.kind === "rejected") {
    return {
      className: "rejected",
      label: "Request rejected",
      consequence: "This request was rejected and will not proceed automatically."
    }
  }
  return {
    className: "recoverable",
    label: item.attention.reason === "question" ? "Needs input" : "Needs attention"
  }
}

export function attentionInboxCounts(items: NativeSessionAttentionIndexItem[]): AttentionInboxCounts {
  return items.reduce<AttentionInboxCounts>((counts, item) => {
    if (item.attention.kind === "authorization") counts.authorization += 1
    else if (item.attention.kind === "recoverable") counts.recoverable += 1
    else if (item.attention.kind === "rejected") counts.rejected += 1
    counts.total += 1
    return counts
  }, { authorization: 0, recoverable: 0, rejected: 0, total: 0 })
}

export function mergedAttentionSessionCount(...groups: ReadonlySet<string>[]): number {
  const keys = new Set<string>()
  for (const group of groups) for (const key of group) keys.add(key)
  return keys.size
}

/** Resolve only small, presentation-safe metadata and only when a new desktop notification is
 * actually emitted. The 30s attention poll remains questions/permissions-only; transcript data is
 * never touched and native history traversal is deliberately bounded. */
async function loadAttentionNotificationContext(
  target: AttentionTarget,
  sessionID: string
): Promise<NativeSessionAttentionNotificationContext | undefined> {
  let cursor: string | undefined
  const seen = new Set<string>()
  for (let pageNumber = 0; pageNumber < NOTIFICATION_CONTEXT_MAX_PAGES; pageNumber += 1) {
    const page = await discoverAgentNativeSessionPage(target.baseConfig, target.agent, cursor)
    const record = page.records.find((candidate) => candidate.session.id === sessionID)
    if (record) {
      const surface = nativeSessionSurfaceTarget(target.machineID, target.baseConfig, record)
      const projectLabel = record.session.project?.name?.trim()
      return {
        sessionTitle: surface.title,
        origin: record.session.origin,
        directory: record.session.directory,
        metadataLoaded: true,
        ...(projectLabel ? { projectLabel } : {})
      }
    }
    if (!page.nextCursor || seen.has(page.nextCursor)) break
    seen.add(page.nextCursor)
    cursor = page.nextCursor
  }
  return undefined
}

/**
 * Compose the mature Session browser with the global attention read model without changing its
 * pagination, ordering or writer semantics. Attention has its own tiny refresh loop and event path;
 * native Session history is touched only when the user explicitly opens an Inbox item or when a new
 * desktop notification performs one bounded metadata lookup for task identity.
 */
export function NativeSessionHome(props: Props) {
  const lk = Boolean(props.lk)
  const [scopes, setScopes] = useState<Record<string, AttentionScope>>({})
  const [knownTargets, setKnownTargets] = useState<Record<string, NativeSessionSurfaceTarget>>({})
  const [openingKey, setOpeningKey] = useState<string | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const [baseAttentionKeys, setBaseAttentionKeys] = useState<ReadonlySet<string>>(() => new Set())
  const generationRef = useRef(0)
  const notificationStateRef = useRef<NativeSessionAttentionNotificationState>({
    scopes: { ...EMPTY_NATIVE_SESSION_ATTENTION_NOTIFICATION_STATE.scopes }
  })
  const notificationContextRef = useRef<Map<string, NativeSessionAttentionNotificationContext>>(new Map())
  const pendingActivationRef = useRef<AndroidAttentionActivation | null>(null)
  const lastAndroidOwnerAlert = useRef<string | null>(null)
  const onOwnerAlert = props.lk?.onOwnerAlert

  const attentionTargets = useMemo<AttentionTarget[]>(() => props.sources.flatMap(({ machine, snapshot, state }) => {
    if (!snapshot || state !== "online") return []
    return snapshot.agents
      .filter(supportsAttention)
      .map((agent) => ({
        key: targetKey(machine.id, agent.id),
        baseConfig: machine.config as ServerConfig,
        agent,
        machineID: snapshot.machine.id,
        machineName: snapshot.machine.name || machine.name,
        notificationSource: lk ? ctoNotificationSource(machine, snapshot.machine) : undefined
      }))
  }), [props.sources, lk])

  const targetSignature = attentionTargets.map((target) => [
    target.key,
    target.machineID,
    target.baseConfig.host,
    target.baseConfig.port,
    target.baseConfig.username,
    target.baseConfig.password,
    target.agent.processID ?? "",
    target.agent.state,
    target.agent.capabilities.questions === true ? "q" : "",
    target.agent.capabilities.permissions === true ? "p" : ""
  ].join(":" )).join("|")

  const targetsRef = useRef<Map<string, AttentionTarget>>(new Map())
  targetsRef.current = new Map(attentionTargets.map((target) => [target.key, target]))
  const refreshEpochs = useRef(new Map<string, object>())

  // Every available harness, not only those with questions or permissions. A Ready or Failed
  // notification can come from any harness (Claude Code included), and its click must find the
  // harness to open the Session; restricting this to attention-capable harnesses made those clicks
  // do nothing.
  const sessionTargets = useMemo<AttentionTarget[]>(() => props.sources.flatMap(({ machine, snapshot, state }) => {
    if (!snapshot || state !== "online") return []
    return snapshot.agents
      .filter((agent) => agent.state === "available" && agent.capabilities.sessions !== false)
      .map((agent) => ({
        key: targetKey(machine.id, agent.id),
        baseConfig: machine.config as ServerConfig,
        agent,
        machineID: snapshot.machine.id,
        machineName: snapshot.machine.name || machine.name,
        notificationSource: lk ? ctoNotificationSource(machine, snapshot.machine) : undefined
      }))
  }), [props.sources, lk])
  const sessionTargetSignature = sessionTargets.map((target) => [
    target.key, target.machineID, target.baseConfig.host, target.baseConfig.port,
    target.baseConfig.username, target.baseConfig.password, target.agent.processID ?? ""
  ].join(":")).join("|")
  const sessionTargetsRef = useRef<Map<string, AttentionTarget>>(new Map())
  sessionTargetsRef.current = new Map(sessionTargets.map((target) => [target.key, target]))
  const findSessionTarget = useCallback((machineID: string, agentID: string) =>
    [...sessionTargetsRef.current.values()].find((candidate) => candidate.machineID === machineID && candidate.agent.id === agentID),
  [])
  const t = useTranslator()
  const notificationPreferences = useNotificationPreferences()
  const selectedKeyRef = useRef(props.selectedKey)
  selectedKeyRef.current = props.selectedKey
  const outcomeTrackerRef = useRef(new SessionOutcomeTracker())

  const rememberAndOpen = useCallback((target: NativeSessionSurfaceTarget) => {
    setKnownTargets((current) => ({ ...current, [target.key]: target }))
    const existingContext = notificationContextRef.current.get(target.key)
    notificationContextRef.current.set(target.key, {
      ...existingContext,
      directory: target.directory,
      sessionTitle: target.title
    })
    props.onOpen(target)
  }, [props.onOpen])

  const openAttentionSession = useCallback(async (target: AttentionTarget, sessionID: string) => {
    const key = sessionKey(target, sessionID)
    if (props.selectedKey === key || openingKey) return
    setOpeningKey(key)
    setOpenError(null)
    try {
      let cursor: string | undefined
      const seen = new Set<string>()
      for (;;) {
        const page = await discoverAgentNativeSessionPage(target.baseConfig, target.agent, cursor)
        const record = page.records.find((candidate) => candidate.session.id === sessionID)
        if (record) {
          const surface = nativeSessionSurfaceTarget(target.machineID, target.baseConfig, record)
          const projectLabel = record.session.project?.name?.trim()
          notificationContextRef.current.set(key, {
            sessionTitle: surface.title,
            origin: record.session.origin,
            directory: record.session.directory,
            metadataLoaded: true,
            ...(projectLabel ? { projectLabel } : {})
          })
          rememberAndOpen(surface)
          return
        }
        if (!page.nextCursor || seen.has(page.nextCursor)) break
        seen.add(page.nextCursor)
        cursor = page.nextCursor
      }
      throw new Error("This Session is no longer available in the native history.")
    } catch (reason) {
      setOpenError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setOpeningKey(null)
    }
  }, [openingKey, props.selectedKey, rememberAndOpen])

  const activateAttention = useCallback((activation: AndroidAttentionActivation) => {
    if (activation.agentID === LK_OWNER_ALERT_TARGET) {
      if (lastAndroidOwnerAlert.current !== activation.sessionID) {
        lastAndroidOwnerAlert.current = activation.sessionID
        onOwnerAlert?.()
      }
      return
    }
    if ([...targetsRef.current.values()].some((target) =>
      target.machineID === activation.machineID && target.notificationSource === "approvals"
    )) {
      pendingActivationRef.current = null
      onOwnerAlert?.()
      return
    }
    const target = findSessionTarget(activation.machineID, activation.agentID)
    if (!target) {
      // A cold Android launch can deliver the notification before machine discovery has settled.
      // Keep the exact identity and retry when the matching capability-scoped target appears.
      pendingActivationRef.current = activation
      return
    }
    pendingActivationRef.current = null
    void openAttentionSession(target, activation.sessionID)
  }, [findSessionTarget, openAttentionSession, onOwnerAlert])

  useEffect(() => subscribeAndroidAttentionActivation(activateAttention), [activateAttention])
  useEffect(() => subscribeWebNotificationActivation(activateAttention), [activateAttention])

  useEffect(() => {
    const visible = selectedNativeSessionFromKey(props.selectedKey)
    void syncVisibleNativeSession(visible).catch(() => undefined)
    return () => {
      void syncVisibleNativeSession(null).catch(() => undefined)
    }
  }, [props.selectedKey])

  useEffect(() => {
    const pending = pendingActivationRef.current
    if (!pending) return
    if (attentionTargets.some((target) =>
      target.machineID === pending.machineID && target.notificationSource === "approvals"
    )) {
      pendingActivationRef.current = null
      onOwnerAlert?.()
      return
    }
    const target = sessionTargets.find((candidate) =>
      candidate.machineID === pending.machineID && candidate.agent.id === pending.agentID
    )
    if (!target) return
    pendingActivationRef.current = null
    void openAttentionSession(target, pending.sessionID)
  }, [attentionTargets, sessionTargets, openAttentionSession, onOwnerAlert])

  const notifyAttention = useCallback(async (
    notification: NativeSessionAttentionNotificationEvent,
    target: AttentionTarget
  ) => {
    // Android posts these from its native service; desktop and web follow the device preferences.
    if (notificationPlatform() === "android" || !notificationKindEnabled("attention")) return
    if (target.notificationSource && muteCtoNotification(loadNotificationPreferences().ctoSessions, target.notificationSource, notification.sessionID)) return
    const key = sessionKey(target, notification.sessionID)
    let context = notificationContextRef.current.get(key)
    if (!context || target.notificationSource === "ordinary" && !context.metadataLoaded) {
      try {
        context = await loadAttentionNotificationContext(target, notification.sessionID)
        if (context) notificationContextRef.current.set(key, context)
      } catch {
        // Notification safety is more important than metadata enrichment. Keep the proven fallback.
      }
    }
    const current = loadNotificationPreferences()
    if (!notificationKindEnabled("attention", current)
        || target.notificationSource && muteCtoNotification(current.ctoSessions, target.notificationSource, notification.sessionID, context)) return
    showSessionNotification(desktopAttentionNotification(notification, context))
  }, [])

  const notifyOutcome = useCallback(async (outcome: SessionOutcome, target: AttentionTarget) => {
    if (!notificationKindEnabled(outcome.kind)) return
    if (target.notificationSource && muteCtoNotification(loadNotificationPreferences().ctoSessions, target.notificationSource, outcome.sessionID)) return
    const key = sessionKey(target, outcome.sessionID)
    // The Session on screen in a focused window needs no notification: its transcript already shows it.
    if (key === selectedKeyRef.current && windowIsInFront()) return
    let context = notificationContextRef.current.get(key)
    if (!context || target.notificationSource === "ordinary" && !context.metadataLoaded) {
      try {
        context = await loadAttentionNotificationContext(target, outcome.sessionID)
        if (context) notificationContextRef.current.set(key, context)
      } catch {
        // The title is enrichment; the notification still names the machine and harness.
      }
    }
    const current = loadNotificationPreferences()
    if (!notificationKindEnabled(outcome.kind, current)
        || target.notificationSource && muteCtoNotification(current.ctoSessions, target.notificationSource, outcome.sessionID, context)) return
    const title = t(outcome.kind === "ready" ? "notify.sessionReady" : "notify.sessionFailed")
    const where = `${target.machineName} · ${target.agent.label}`
    const sessionTitle = context?.sessionTitle?.trim() || `Session ${shortSessionID(outcome.sessionID)}`
    const body = [sessionTitle, context?.projectLabel ? `${where} · ${context.projectLabel}` : where].join("\n")
    showSessionNotification({
      title,
      body,
      overlayDescription: `${title} · ${sessionTitle}`.slice(0, 240),
      target: { machineID: target.machineID, agentID: target.agent.id, sessionID: outcome.sessionID }
    })
  }, [t])

  /**
   * Desktop and web notice a finished turn by reading each harness's Session status list, the same
   * authoritative source the Android service polls. Live events alone cannot be trusted for this:
   * several harnesses only send session.updated, and another client may own the turn. A Session
   * must be seen working before its end is announced, so opening the app stays silent.
   */
  useEffect(() => {
    if (notificationPlatform() === "android") return
    if (!notificationPreferences.enabled || (!notificationPreferences.ready && !notificationPreferences.failed)) return
    let disposed = false
    const inFlight = new Set<string>()
    const tracker = outcomeTrackerRef.current
    const poll = async (target: AttentionTarget) => {
      if (inFlight.has(target.key)) return
      inFlight.add(target.key)
      try {
        const statuses = await api.listStatuses(nativeSessionConfig(target.baseConfig, target.agent))
        if (disposed) return
        for (const outcome of tracker.observe(target.key, statuses)) void notifyOutcome(outcome, target)
      } catch {
        // An unreachable machine is retried on the next tick; its rail shows the connection state.
      } finally {
        inFlight.delete(target.key)
      }
    }
    const pollAll = () => {
      const targets = [...sessionTargetsRef.current.values()]
      tracker.retain(targets.map((target) => target.key))
      for (const target of targets) void poll(target)
    }
    pollAll()
    const timer = window.setInterval(pollAll, OUTCOME_POLL_MS)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [notificationPreferences.enabled, notificationPreferences.ready, notificationPreferences.failed, sessionTargetSignature, notifyOutcome])

  const refreshAttentionTarget = useCallback(async (candidate: NativeSessionAttentionLiveTarget, generation: number) => {
    const target = targetsRef.current.get(candidate.key)
    if (!target) return
    const epoch = {}
    refreshEpochs.current.set(candidate.key, epoch)
    const result = await loadNativeSessionAttentionIndex(target.baseConfig, target.agent)
    if (generationRef.current !== generation || refreshEpochs.current.get(candidate.key) !== epoch) return
    const latest = targetsRef.current.get(candidate.key)
    if (!latest || !sameAttentionTarget(target, latest)) return

    const notificationResult = reconcileNativeSessionAttentionNotifications(notificationStateRef.current, [{
      machineID: latest.machineID,
      machineName: latest.machineName,
      agentID: latest.agent.id,
      agentLabel: latest.agent.label,
      index: result
    }])
    notificationStateRef.current = notificationResult.state
    for (const notification of notificationResult.notifications) {
      void notifyAttention(notification, latest)
    }

    setScopes((current) => {
      const existing = current[candidate.key]
      const previous = existing && sameAttentionTarget(existing.target, latest) ? existing : undefined
      const index = !result.complete && previous
        ? { ...result, items: previous.index.items }
        : result
      const receipts = reconcileInboxReceipts(previous?.receipts ?? new Map(), previous?.index.items ?? [],
        index.items, latest.notificationSource === "approvals", result.complete, Date.now())
      return { ...current, [candidate.key]: { target: latest, index, receipts } }
    })
  }, [notifyAttention])

  useEffect(() => subscribeDesktopAttentionActivation(activateAttention), [activateAttention])

  const lkAttentionVisible = Boolean(props.lk?.attentionVisible)
  useEffect(() => {
    const generation = ++generationRef.current
    refreshEpochs.current.clear()
    setScopes((current) => Object.fromEntries(
      Object.entries(current).filter(([key, scope]) => {
        const active = targetsRef.current.get(key)
        return active && sameAttentionTarget(active, scope.target)
      })
    ))

    const refreshAll = () => {
      for (const target of targetsRef.current.values()) void refreshAttentionTarget(target, generation)
    }

    refreshAll()
    const live = startNativeSessionAttentionLiveRefresh({
      targets: attentionTargets,
      onRefresh: (target) => void refreshAttentionTarget(target, generation),
      onResolution: (target, sessionID, kind, resolution) => {
        if (generationRef.current !== generation) return
        setScopes((current) => {
          const scope = current[target.key]
          if (!scope) return current
          const receipts = applyInboxResolution(scope.receipts, scope.index.items, scope.target.notificationSource === "approvals",
            sessionID, kind, resolution, Date.now())
          return receipts === scope.receipts ? current : { ...current, [target.key]: { ...scope, receipts } }
        })
      }
    })
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshAll()
    }, lkAttentionVisible ? HOME_REFRESH_MS : ATTENTION_FALLBACK_MS)
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshAll()
    }
    const onPageShow = () => refreshAll()
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("pageshow", onPageShow)

    return () => {
      live.close()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("pageshow", onPageShow)
    }
  }, [refreshAttentionTarget, targetSignature, lkAttentionVisible])

  const inbox = useMemo<InboxEntry[]>(() => Object.values(scopes)
    .flatMap((scope) => scope.index.items.map((item) => ({
      target: scope.target,
      item,
      complete: scope.index.complete
    })))
    .sort((left, right) =>
      attentionRank(left.item) - attentionRank(right.item)
      || left.target.machineName.localeCompare(right.target.machineName)
      || left.target.agent.label.localeCompare(right.target.agent.label)
      || left.item.sessionID.localeCompare(right.item.sessionID)
    ), [scopes])

  const inboxSessionKeys = useMemo<ReadonlySet<string>>(() => new Set(
    inbox.map((entry) => sessionKey(entry.target, entry.item.sessionID))
  ), [inbox])
  const totalAttentionCount = useMemo(
    () => mergedAttentionSessionCount(baseAttentionKeys, inboxSessionKeys),
    [baseAttentionKeys, inboxSessionKeys]
  )
  useEffect(() => {
    props.onAttentionCountChange?.(totalAttentionCount)
  }, [props.onAttentionCountChange, totalAttentionCount])

  const attentionInbox = inbox.length || openError ? (
        <section className="hr-native-attention-inbox" aria-label="Session attention" aria-live="polite">
          {inbox.length ? (
            <div className="hr-native-attention-list">
              {inbox.map((entry) => {
                const key = sessionKey(entry.target, entry.item.sessionID)
                const selected = props.selectedKey === key
                const known = knownTargets[key]
                const presentation = attentionPresentation(entry.item)
                const permission = entry.item.permissions[0]
                return (
                  <button
                    type="button"
                    className={`hr-native-attention-row ${presentation.className}${selected ? " selected" : ""}`}
                    key={`${entry.target.key}:${entry.item.sessionID}`}
                    onClick={() => void openAttentionSession(entry.target, entry.item.sessionID)}
                    disabled={openingKey === key}
                    aria-current={selected ? "page" : undefined}
                    aria-label={`${presentation.label}: ${known?.title || entry.item.sessionID}, ${entry.target.agent.label}, ${entry.target.machineName}`}
                  >
                    <span className="hr-native-attention-copy">
                      <strong>{presentation.label}</strong>
                      <small>{entrySummary(entry.item)}</small>
                      {presentation.consequence ? <em>{presentation.consequence}</em> : null}
                    </span>
                    <span className="hr-native-attention-identity">
                      <strong>{known?.title || `Session ${shortSessionID(entry.item.sessionID)}`}</strong>
                      <small>{entry.target.machineName} · {entry.target.agent.label}</small>
                      {known?.directory ? <code title={known.directory}>{known.directory}</code> : permission?.patterns?.length ? <code title={permission.patterns.join(", ")}>{permission.patterns[0]}</code> : null}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : null}
          {openError ? <div className="hr-native-attention-error" role="alert">{openError}</div> : null}
        </section>
  ) : null
  const onAttentionError = props.lk?.onAttentionError
  useEffect(() => onAttentionError?.(openError || undefined), [onAttentionError, openError])
  const lkPendingRows = useMemo<LkPendingRow[] | undefined>(() => {
    if (!props.lk) return undefined
    const rows = new Map<string, LkPendingRow & { attention: HomeAttention[] }>()
    const now = Date.now()
    const rowFor = (target: AttentionTarget, sessionID: string, sessionTitle?: string) => {
      const routeKey = sessionKey(target, sessionID)
      const existing = rows.get(routeKey)
      if (existing) return existing
      const known = knownTargets[routeKey]
      const row = {
        routeKey, sessionId: sessionID, machineId: target.machineID,
        backend: nativeSessionConfig(target.baseConfig, target.agent).backend,
        project: known?.directory.split(/[\\/]/).filter(Boolean).pop() || "",
        agent: target.agent.label, title: known?.title || sessionTitle || "",
        attention: [] as HomeAttention[], disabled: openingKey === routeKey,
        open: () => void openAttentionSession(target, sessionID)
      }
      rows.set(routeKey, row)
      return row
    }
    for (const { target, item } of inbox) {
      const approvals = target.notificationSource === "approvals"
      const config = nativeSessionConfig(target.baseConfig, target.agent)
      const directory = knownTargets[sessionKey(target, item.sessionID)]?.directory
      for (const identity of pendingAttention(item)) {
        const key = attentionRequestKey(identity)
        if (scopes[target.key].receipts.has(key)) continue
        const source = attentionSource(identity, approvals)
        const sessionTitle = identity.kind === "question" ? identity.request.sessionTitle : undefined
        rowFor(target, item.sessionID, sessionTitle).attention.push({
          key, kind: identity.kind, source, inline: {
            ...identity, config, directory, machineID: target.machineID,
            refresh: () => refreshAttentionTarget(target, generationRef.current),
            record: (outcome) => setScopes((current) => {
              const scope = current[target.key]
              if (!scope || !sameAttentionTarget(scope.target, target)) return current
              const receipts = rememberInboxReceipt(scope.receipts, inboxReceipt(identity, approvals, outcome, Date.now()))
              return { ...current, [target.key]: { ...scope, receipts } }
            })
          }
        })
      }
    }
    const recent = Object.values(scopes).flatMap(({ target, receipts }) =>
      [...receipts.values()].filter((receipt) => now - receipt.observedAt < ATTENTION_RECEIPT_MS).map((receipt) => ({ target, receipt })))
      .sort((a, b) => b.receipt.observedAt - a.receipt.observedAt)
    for (const { target, receipt } of recent.slice(0, 20)) {
      rowFor(target, receipt.sessionID, receipt.sessionTitle).attention.push({
        key: receipt.key, kind: receipt.kind, source: receipt.source, outcome: receipt.outcome
      })
    }
    return [...rows.values()]
  }, [inbox, scopes, knownTargets, openingKey, openAttentionSession, Boolean(props.lk), refreshAttentionTarget])

  return (
    <NativeSessionHomeBase
      {...props}
      lkPendingRows={lkPendingRows}
      lkAttentionError={openError || undefined}
      attentionInbox={attentionInbox}
      attentionInboxCount={inbox.length}
      attentionSessionKeys={inboxSessionKeys}
      onAttentionCountChange={() => {}}
      onAttentionKeysChange={setBaseAttentionKeys}
      onOpen={rememberAndOpen}
    />
  )
}

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { api, type MessagePage } from "../api"
import { ChevronDownIcon, RefreshIcon, ShieldIcon, SparkIcon } from "../Icons"
import { HarnessMenu } from "./harness-menu"
import type { AttachmentPart } from "../attachments"
import { createCoalescedTailRefresh, TAIL_REFRESH_STALL_MS } from "../coalesced-tail-refresh"
import type { ConversationController } from "../conversation-controller"
import { conversationTurnSessionID, conversationTurns, type ConversationRuntime, type ConversationTurn } from "../conversation-runtime"
import { midTurnPromptPolicy, messageRowText, type QueuedPromptEntry } from "../mid-turn-policy"
import { loadInitialMessageFeed, mergeLatestMessageFeed, prependOlderMessagePage } from "../message-pages"
import { isMachineTransportFailure as isTransportFailure } from "../machine-request-error"
import { provenCopilotAutoDefault, shouldClearDeferredCatalogDefault } from "../native-session-model"
import { nativeSessionRouteChanged, type NativeSessionRouteContinueInput, type NativeSessionRouteMachine } from "../native-session-routing"
import type { SavedServerProfile } from "../serverProfiles"
import { taskClient, type AgentModelScope } from "../taskClient"
import { startTaskDeskSessionLiveRefresh } from "../taskdesk-session-live-refresh"
import type {
  BackendKind,
  CommandInfo,
  MachineAgentHost,
  MessageEnvelope,
  MessagePart,
  NativeTurnCompletion,
  ModelOption,
  ModelSelection,
  PermissionRequest,
  QuestionRequest,
  ServerConfig
} from "../types"
import {
  buildConversationTimeline,
  CONVERSATION_EVENT_ROLE,
  leadingAssistantMessage,
  type WorkThreadMessage,
  type WorkThreadAgentMeta
} from "../work-thread-timeline"
import { ModelPicker, modelOptionKey } from "./model-picker"
import { TaskDeskConversation } from "./taskdesk-conversation"
import { TaskDeskMessageContent } from "./taskdesk-message-content"
import { WorkThreadAttention } from "./work-thread-attention"
import { TakeoverControl } from "./takeover-control"
import { SessionModeList, SessionModeMenu, useSessionModes } from "./session-mode-control"
import { harnessIconUrl } from "../harness-icons"
import { useTranslator } from "../useTranslator"
import { LkToolOutput } from "../lk/tool-output"
import { DictationControl, VoiceIcon } from "../lk/voice-controls"
import { speakReply, stopReplySpeech } from "../lk/voice-device"
import { appendDictation } from "../lk/voice-text"
import { useDictationLanguage } from "../lk/voice-preferences"
import { nativeLiveReply, replyPlainText } from "../lk/voice-live-protocol"
import { LiveVoiceScreen } from "../lk/voice-live-screen"
import { useScheduledPrompts, type ScheduledPrompt } from "../lk/scheduled-prompt"
import { ScheduledPromptSheet } from "../lk/scheduled-prompt-sheet"
import { scheduledCountdown } from "../lk/scheduled-prompt-time"
import { LkSheet, type LkConversationOptions } from "../lk/chat-shell"

const INITIAL_PAGE_SIZE = 200
const LK_HISTORY_SLOW_MS = 10_000
const OLDER_PAGE_SIZE = 500
const INITIAL_HISTORY_BACKFILL_PAGES = 3
const ACTIVE_RECONCILE_MS = 5_000
const REPLY_SETTLE_RECONCILE_MS = 1_500
const REPLY_SETTLE_IDLE_GRACE_MS = 20_000
const IDLE_RECONCILE_MS = 30_000
const DRAFT_STORAGE_PREFIX = "harness-remote.taskdesk.draft."
// A synchronous localStorage write per keystroke is a measurable input cost on Android WebView and
// on long conversations. The draft is still flushed before the conversation is left.
const DRAFT_PERSIST_DEBOUNCE_MS = 400
const NATIVE_ROUTE_MODEL_SCOPE: AgentModelScope = {}


type SessionTarget = {
  sessionID: string
  agentID: string
  directory: string
  config: ServerConfig
}

type SessionFeed = {
  messages: MessageEnvelope[]
  before?: string
  hasMore: boolean
}

type OptimisticPrompt = {
  text: string
  priorTurnID: string | null
  attachments: AttachmentPart[]
}

type Props = {
  conversation: ConversationRuntime
  baseConfig: ServerConfig
  agents: MachineAgentHost[]
  onConversationUpdate: (conversation: ConversationRuntime) => void
  onAttentionChange?: (needsAttention: boolean) => void
  commands?: CommandInfo[]
  /**
   * Which catalog identity this conversation's model picker should ask for. Defaults to the Work
   * Thread, which is what a Task-backed conversation means. A native-Session surface passes the
   * daemon's real catalog scope instead of a synthetic thread id, so it does not have to rewrite
   * this shared client for every other consumer.
   */
  modelScope?: AgentModelScope
  /**
   * Native Session model authority arrives from transcript metadata after this controller mounts.
   * Until then an empty choice means the harness default; do not present the catalog's first model
   * as if it were the Session's persisted selection.
   */
  deferModelFallback?: boolean
  /** Explicit I/O boundary. Native Sessions provide a Session-scoped controller. */
  controller: ConversationController
  /** A background native recovery read must rehydrate the mounted transcript, not only runtime state. */
  transcriptRefreshToken?: number
  /**
   * Bumped every time the user explicitly opens this Session surface. A Session that stays mounted
   * behind the mobile rail (or is re-opened while already selected) must not keep re-reading the
   * "getting started" state of a Send it made in a previous view: the turn is already working.
   */
  surfaceViewRevision?: number
  /** Backend mutations/catalog reads pause while the owning machine is reconnecting. */
  interactionEnabled?: boolean
  writeAccess?: import("../types").SessionWriteAccess
  /** Surface a Session-scoped transport failure to the machine runtime immediately. */
  onConnectionIssue?: () => void
  routing?: {
    currentMachineID: string
    machines: NativeSessionRouteMachine[]
    onContinue: (input: NativeSessionRouteContinueInput) => Promise<void>
  }
  /** Session-level context that shares the toolbar row instead of claiming a row of its own. */
  toolbarAccessory?: ReactNode
  lk?: Pick<LkConversationOptions, "modelRequest" | "focusComposer" | "autoRead" | "live">
  onHistoryPage?: (sessionId: string, page: MessagePage, before?: string) => void
}

function assistantMessageHasSignal(message: WorkThreadMessage): boolean {
  if (message.info.role !== "assistant") return false
  // An error-only assistant envelope has no text/reasoning/tool part, but it is still meaningful
  // output and must remain visible. Only a truly empty neutral envelope is presentation noise while
  // the shared getting-started indicator owns the wait.
  if (message.info.error || message.taskdesk?.stop) return true
  return message.parts.some((part) => {
    if (part.type === "tool") return true
    if (part.type === "reasoning") return Boolean(part.text?.trim() || part.time?.start)
    return part.type === "text" && Boolean(part.text?.trim())
  })
}

function supportedBackend(value: string, fallback: BackendKind): BackendKind {
  return value === "opencode" || value === "opencode2" || value === "omp" || value === "pi" || value === "claude" || value === "codex" || value === "copilot" || value === "mimo" || value === "deepseek" || value === "antigravity"
    ? value
    : fallback
}

function configForAgent(base: ServerConfig, agents: MachineAgentHost[], agentID: string): ServerConfig {
  const agent = agents.find((candidate) => candidate.id === agentID)
  return {
    ...base,
    backend: supportedBackend(agent?.backend || agentID, base.backend),
    agentId: agentID
  }
}

function agentForTurn(conversation: ConversationRuntime, turn: ConversationTurn | null | undefined): string {
  return turn?.agentId || conversation.agentId
}

function agentMap(agents: MachineAgentHost[]): WorkThreadAgentMeta {
  return Object.fromEntries(agents.map((agent) => [agent.id, { label: agent.label, backend: agent.backend }]))
}

function agentLabel(agents: MachineAgentHost[], agentID: string): string {
  return agents.find((agent) => agent.id === agentID)?.label || agentID || "Coding agent"
}


function isActive(conversation: ConversationRuntime): boolean {
  return conversation.status === "starting" || conversation.status === "running"
}

function modelKey(model?: ModelSelection | null): string {
  return model ? modelOptionKey(model as ModelOption) : ""
}

export function modelForCurrentDestination(
  model: ModelSelection | null,
  current: { agentID: string; backend?: string },
  destination: { agentID: string; backend?: string },
  sameMachine: boolean
): ModelSelection | null {
  return model && sameMachine && current.agentID === destination.agentID && current.backend === destination.backend
    ? model
    : null
}

function lastModelForAgent(conversation: ConversationRuntime, agentID: string): ModelSelection | null {
  const turns = conversationTurns(conversation)
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]
    if (agentForTurn(conversation, turn) !== agentID || !turn.model) continue
    return turn.model
  }
  return conversation.agentId === agentID ? conversation.model ?? null : null
}

function sessionTargets(conversation: ConversationRuntime, baseConfig: ServerConfig, agents: MachineAgentHost[]): SessionTarget[] {
  const bySession = new Map<string, SessionTarget>()
  for (const turn of conversationTurns(conversation)) {
    const session = conversationTurnSessionID(turn)
    if (!session || bySession.has(session)) continue
    const agentID = agentForTurn(conversation, turn)
    bySession.set(session, {
      sessionID: session,
      agentID,
      directory: turn.directory || conversation.directory,
      config: configForAgent(baseConfig, agents, agentID)
    })
  }
  return [...bySession.values()]
}

function runtimeSignature(conversation: ConversationRuntime): string {
  const turns = conversationTurns(conversation).map((turn) => [
    turn.id || "",
    turn.sequence || 0,
    turn.agentId || "",
    conversationTurnSessionID(turn) || "",
    turn.status || "",
    turn.prompt || "",
    turn.outcome || "",
    typeof turn.error === "object" ? turn.error?.message || "" : String(turn.error || ""),
    turn.startedAt || "",
    turn.finishedAt || ""
  ])
  return JSON.stringify([
    conversation.id,
    conversation.status,
    conversation.error?.message || "",
    conversation.finishedAt || "",
    turns
  ])
}

function sameRequests<T extends { id: string }>(left: T[], right: T[], sameDetail?: (before: T, after: T) => boolean): boolean {
  return left.length === right.length && left.every((item, index) => {
    const next = right[index]
    return next && item.id === next.id && (!sameDetail || sameDetail(item, next))
  })
}

function useElapsedSeconds(startedAt?: string): number {
  const start = Date.parse(startedAt || "")
  const running = Number.isFinite(start)
  const [elapsed, setElapsed] = useState(() => running ? Math.max(0, Math.floor((Date.now() - start) / 1_000)) : 0)

  useEffect(() => {
    if (!running) {
      // No running turn means no clock. Keeping a 1s interval alive here woke the whole conversation
      // toolbar every second while the agent was idle.
      setElapsed(0)
      return
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1_000)))
    tick()
    const timer = window.setInterval(tick, 1_000)
    return () => window.clearInterval(timer)
  }, [startedAt, running, start])

  return elapsed
}

/**
 * The pill used to know only working / questions-pending / ready, so a failed or cancelled
 * Conversation reported "Ready" here while its own card in the list said "Needs attention" or
 * "Stopped". The detail view was the one hiding the problem, and for a cancelled Conversation the
 * interruption was not visible anywhere — the opposite of the fidelity rule in #197.
 */
function conversationOutcome(status: string): { state: "attention" | "stopped"; text: string } | null {
  if (status === "failed") return { state: "attention", text: "Needs attention" }
  if (status === "cancelled") return { state: "stopped", text: "Stopped" }
  return null
}

export function ConversationStatePill({
  working,
  attention,
  workingLabel,
  startedAt,
  status,
  detail,
  listeningLabel
}: {
  working: boolean
  attention: boolean
  workingLabel: string
  startedAt?: string
  status: string
  detail?: string
  /** Set while the agent's turn has ended but it is still waiting on background work it started. */
  listeningLabel?: string
}) {
  const elapsed = useElapsedSeconds(working && !attention ? startedAt : undefined)
  const outcome = working || attention ? null : conversationOutcome(status)
  const listening = !attention && !working && !outcome && Boolean(listeningLabel)
  const state = attention ? "attention" : working || listening ? "working" : outcome?.state || "ready"
  const text = attention
    ? "Needs attention"
    : working
      ? `${workingLabel}${elapsed >= 2 ? ` · ${elapsed}s` : ""}`
      : listening ? listeningLabel : outcome?.text || "Ready"
  // The toolbar may shorten a long state with an ellipsis, so the tooltip always carries the full text.
  return <span className={`tdw-conversation-state ${state}`} title={outcome && detail ? detail : text}><i aria-hidden="true" /><span>{text}</span></span>
}

const WorkThreadBubble = memo(function WorkThreadBubble({
  message,
  activity,
  lk,
  onContinue,
  continueDisabled,
  read
}: {
  message: WorkThreadMessage
  activity?: string
  lk?: boolean
  onContinue?: () => void
  continueDisabled?: boolean
  read?: (message: WorkThreadMessage) => void
}) {
  const meta = message.taskdesk
  if (message.info.role === CONVERSATION_EVENT_ROLE) {
    return (
      <div className="tdw-conversation-event">
        <span>{message.parts.find((part) => part.type === "text")?.text || "Conversation event"}</span>
      </div>
    )
  }
  const isUser = message.info.role === "user"
  const label = isUser ? "You" : meta?.agentLabel || "Coding agent"
  const icon = !isUser ? harnessIconUrl(meta?.agentBackend) : undefined
  return (
    <article className={`uw-message ${isUser ? "uw-message-user" : "uw-message-agent"}`}>
      <div className={`uw-avatar ${isUser ? "uw-avatar-user" : "uw-avatar-agent"}`} aria-hidden="true">
        {isUser ? "You" : icon ? <img src={icon} alt="" /> : label.slice(0, 2).toUpperCase()}
      </div>
      <div className="uw-message-body">
        {/* One identity row per reply, and the live state is *in* it: the same avatar and the same
            line the reply will carry when it is finished, reading "<agent> is working" while it is
            not. A separate status row under this one would be a second name for the same turn. */}
        <header>
          <strong className={activity ? "uw-message-working" : undefined} {...(activity ? { role: "status", "aria-live": "polite" as const } : {})}>{activity || label}</strong>
          <time>{message.info.time.created ? new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(message.info.time.created) : ""}</time>
        </header>
        <TaskDeskMessageContent message={message} lk={lk} onContinue={onContinue} continueDisabled={continueDisabled} />
        {!isUser && read && message.parts.some((part) => part.type === "text" && part.text?.trim())
          ? <button type="button" className="lk-read-reply" aria-label="Read reply aloud" title="Read reply aloud" onClick={() => read(message)}><VoiceIcon kind="speaker" /></button>
          : null}
      </div>
    </article>
  )
})

export function WorkThreadConversation({
  conversation,
  baseConfig,
  agents,
  onConversationUpdate,
  onAttentionChange,
  commands = [],
  modelScope,
  deferModelFallback = false,
  controller,
  transcriptRefreshToken = 0,
  surfaceViewRevision = 0,
  interactionEnabled = true,
  writeAccess,
  onConnectionIssue,
  routing,
  toolbarAccessory,
  lk,
  onHistoryPage
}: Props) {
  // Read-only still loads and refreshes the transcript; disconnects pause the transport itself.
  const viewOnly = writeAccess === "terminal" || writeAccess === "unverified"
  const terminalControl = writeAccess === "collab"
  const controlsEnabled = interactionEnabled && !viewOnly
  const draftStorageKey = `${DRAFT_STORAGE_PREFIX}${conversation.id}`
  const lkHistory = Boolean(lk)
  const onHistoryPageRef = useRef(onHistoryPage)
  onHistoryPageRef.current = onHistoryPage
  const initialReads = useRef(new Map<string, Promise<MessagePage>>())
  const initialAgentID = agentForTurn(conversation, conversation.currentTurn)
  const initialModelKey = modelKey(lastModelForAgent(conversation, initialAgentID))
  const [feeds, setFeeds] = useState<Record<string, SessionFeed>>({})
  const feedsRef = useRef<Record<string, SessionFeed>>({})
  const [loading, setLoading] = useState(true)
  const [slowHistory, setSlowHistory] = useState(false)
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [draft, setDraft] = useState(() => localStorage.getItem(draftStorageKey) || "")
  const [attachments, setAttachments] = useState<AttachmentPart[]>([])
  const [sending, setSending] = useState(false)
  // Explicit presentation phase for the reply that has been requested but has not produced any
  // meaningful assistant activity yet. Do not derive this only from transport/runtime state:
  // OpenCode can acknowledge quickly and publish an empty assistant envelope before React commits
  // the transient `sending` frame. The user must still see the same pending row as every harness.
  const [replyPending, setReplyPending] = useState(false)
  // The pending reply is the running turn carrying on after a prompt was steered into it, not a new
  // reply starting: it reads "is working", never "getting started".
  const [steeredReply, setSteeredReply] = useState(false)
  useEffect(() => { if (!replyPending) setSteeredReply(false) }, [replyPending])
  // Whether the reply currently being prepared was requested from *this* view of the Session. A Send
  // made before the user navigated away must not keep labelling the live turn "getting started" when
  // they come back; only a Send made while they are watching may.
  const [sentInCurrentView, setSentInCurrentView] = useState(false)
  // The prompt that has been sent but is not yet in the transcript, with the turn that was current
  // when it was sent. See `visibleTimeline`.
  const [pendingPrompt, setPendingPrompt] = useState<OptimisticPrompt | null>(null)
  const [uncertainDelivery, setUncertainDelivery] = useState<OptimisticPrompt | null>(null)
  // A prompt can be accepted before the final native assistant envelope is readable. Keep the exact
  // accepted turn in a short settle state so an early idle edge or a missed mobile SSE event cannot
  // make the mounted Session stop reconciling before its reply is actually visible.
  const [awaitingReplyTurnID, setAwaitingReplyTurnID] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [modelError, setModelError] = useState<string | null>(null)
  const [questions, setQuestions] = useState<QuestionRequest[]>([])
  const [permissions, setPermissions] = useState<PermissionRequest[]>([])
  const [turnCompletions, setTurnCompletions] = useState<ReadonlyMap<string, NativeTurnCompletion>>()
  const earlyCompletion = useRef<{ priorId?: string; sessionID: string; value: NativeTurnCompletion; time: number } | null>(null)
  const [targetAgentID, setTargetAgentID] = useState(initialAgentID)
  const [targetMachineID, setTargetMachineID] = useState(routing?.currentMachineID || "")
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [variantsOnDemand, setVariantsOnDemand] = useState(false)
  const [variantDiscovery, setVariantDiscovery] = useState<{ key: string; error?: boolean } | null>(null)
  const discoveredVariantsRef = useRef(new Set<string>())
  const t = useTranslator()
  const dictationLanguage = useDictationLanguage()
  const [targetModelKey, setTargetModelKey] = useState(initialModelKey)
  const [controlsOpen, setControlsOpen] = useState(false)
  const [deliveryMenu, setDeliveryMenu] = useState(false)
  const [scheduleSheet, setScheduleSheet] = useState<"create" | ScheduledPrompt | null>(null)
  const [scheduleActions, setScheduleActions] = useState<string | null>(null)
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [scheduleError, setScheduleError] = useState("")
  const scheduleAttempt = useRef<{ text: string; minutes: number; at: number; clientRequestId: string; delivery: "queue" | "steer"; model?: ModelSelection | null } | null>(null)
  const [scheduleNow, setScheduleNow] = useState(Date.now)
  const effortAnchorRef = useRef<HTMLDivElement>(null)
  const [effortCardBottom, setEffortCardBottom] = useState<number | null>(null)
  // Mahurley skin: an error stays on screen until the user dismisses it, even if the app clears it
  // on its own a moment later (reconnect, late delivery), so a fleeting failure is never missed.
  const [stickyError, setStickyError] = useState<string | null>(null)
  // Bumped on every reset so the icon replays its spin even when the effort was already default.
  const [effortResetSpin, setEffortResetSpin] = useState(0)
  // The catalog effect must depend on the scope's value, not a caller's object identity: a fresh
  // object per render would restart model discovery on every render.
  const modelScopeKey = modelScope ? `${modelScope.workThreadId ?? ""}|${modelScope.projectId ?? ""}` : ""
  const loadGeneration = useRef(0)
  const modelGeneration = useRef(0)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const targetAgentIDRef = useRef(targetAgentID)
  const routeSelectionTouchedRef = useRef(false)
  const observedConversationModelKeyRef = useRef(initialModelKey)
  const modelSelectionTouchedRef = useRef(false)
  const sendInFlightRef = useRef(false)
  const stopInFlightRef = useRef(false)
  const tailRefreshRef = useRef(createCoalescedTailRefresh())
  // Start times (0 when idle), not booleans: a read that never settles must not block every later
  // poll and foreground reconciliation. After the stall window a new pass may start.
  const attentionInFlightRef = useRef(0)
  const reconcileInFlightRef = useRef(0)
  const conversationRef = useRef(conversation)
  const agentsRef = useRef(agents)
  const onConversationUpdateRef = useRef(onConversationUpdate)
  const onAttentionChangeRef = useRef(onAttentionChange)
  const onConnectionIssueRef = useRef(onConnectionIssue)
  const priorInteractionEnabledRef = useRef(interactionEnabled)
  const uncertainDeliveryRef = useRef(uncertainDelivery)

  conversationRef.current = conversation
  agentsRef.current = agents
  onConversationUpdateRef.current = onConversationUpdate
  onAttentionChangeRef.current = onAttentionChange
  onConnectionIssueRef.current = onConnectionIssue
  uncertainDeliveryRef.current = uncertainDelivery

  const targets = useMemo(() => sessionTargets(conversation, baseConfig, agents), [conversation.id, conversation.turns, conversation.currentTurn, conversation.directory, baseConfig, agents])
  const targetSignature = targets.map((target) => `${target.sessionID}:${target.agentID}:${target.directory}`).join("|")
  const agentsSignature = agents.map((agent) => `${agent.id}:${agent.label}:${agent.backend}`).join("|")
  const agentsByID = useMemo(() => agentMap(agents), [agentsSignature])
  const currentAgentID = agentForTurn(conversation, conversation.currentTurn)
  const currentConversationModelKey = modelKey(lastModelForAgent(conversation, currentAgentID))
  const currentAgent = agents.find((agent) => agent.id === currentAgentID)
  const currentSessionID = conversationTurnSessionID(conversation.currentTurn)
  const currentTarget = currentSessionID ? targets.find((target) => target.sessionID === currentSessionID) : undefined
  const activityTarget = lk && controlsEnabled && currentAgent?.backend === "omp" ? currentTarget : undefined
  const [takeoverReceipt, setTakeoverReceipt] = useState<{ sessionID: string; time: number }>()
  const [takeoverControl, setTakeoverControl] = useState<{ target: typeof activityTarget; reason: string }>()
  const takeBackInFlight = useRef(false)
  const [takingBack, setTakingBack] = useState(false)
  const ownerActivityVersion = useRef(0)
  const takeoverReason = takeoverControl?.target === activityTarget ? takeoverControl?.reason : undefined
  function takeBack() {
    if (!activityTarget || !takeoverReason || takeBackInFlight.current) return
    const target = activityTarget
    takeBackInFlight.current = true
    ownerActivityVersion.current++
    setTakingBack(true)
    void api.ownerTakeBack(target.config, target.sessionID, target.directory).then(() => {
      setTakeoverControl((current) => current?.target === target ? undefined : current)
    }).catch(() => setError("Couldn't take back this session. Try again.")).finally(() => {
      takeBackInFlight.current = false
      setTakingBack(false)
    })
  }

  useEffect(() => {
    if (!activityTarget) return
    const { config, sessionID, directory } = activityTarget
    let active = true
    let inFlight = false
    let lastSent = 0
    function touch() {
      if (document.visibilityState !== "visible" || inFlight || Date.now() - lastSent < 1500) return
      inFlight = true
      lastSent = Date.now()
      const requestVersion = ownerActivityVersion.current
      void api.ownerSessionActivity(config, sessionID, directory).then((reply) => {
        if (!active || takeBackInFlight.current || requestVersion !== ownerActivityVersion.current) return
        setTakeoverControl(reply?.controller?.reason ? { target: activityTarget, reason: reply.controller.reason } : undefined)
        if (Number.isFinite(reply?.answeredAt)) {
          setTakeoverReceipt({ sessionID, time: reply.answeredAt as number })
        }
      }).catch(() => { /* Older bridges do not advertise takeover. */ }).finally(() => { inFlight = false })
    }
    touch()
    const timer = window.setInterval(touch, 5_000)
    document.addEventListener("visibilitychange", touch)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", touch)
    }
  }, [activityTarget])
  const scheduled = useScheduledPrompts(lk && currentAgent?.transport === "acp" ? currentTarget : undefined)
  const hasSchedules = scheduled.rows.length > 0
  useEffect(() => {
    if (!hasSchedules) return
    setScheduleNow(Date.now())
    const timer = window.setInterval(() => setScheduleNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasSchedules])
  const selectedRouteMachine = routing?.machines.find((machine) => machine.machineID === targetMachineID)
  const destinationAgents = routing ? (selectedRouteMachine?.agents || []) : agents
  const destinationConfig = selectedRouteMachine?.config || baseConfig
  const destinationAgent = destinationAgents.find((agent) => agent.id === targetAgentID)
  const currentModelForPicker = modelForCurrentDestination(
    lastModelForAgent(conversation, currentAgentID),
    { agentID: currentAgentID, backend: currentAgent?.backend },
    { agentID: targetAgentID, backend: destinationAgent?.backend },
    !routing || targetMachineID === routing.currentMachineID
  )
  const routeChanged = nativeSessionRouteChanged(
    routing,
    routeSelectionTouchedRef.current,
    targetAgentID,
    currentAgentID
  )
  // The mode belongs to the Session that is open now. A pending switch to another harness would
  // start a new Session there, so the current Session's mode is not offered meanwhile.
  const modeTargetConfig = currentTarget?.config
  const modeTarget = useMemo(() => (
    currentTarget && modeTargetConfig && currentAgent?.capabilities?.sessionModes === true && !routeChanged && !viewOnly && !terminalControl
      ? { config: modeTargetConfig, agentID: currentTarget.agentID, sessionID: currentTarget.sessionID, directory: currentTarget.directory }
      : undefined
  ), [currentTarget?.agentID, currentTarget?.sessionID, currentTarget?.directory, modeTargetConfig, currentAgent?.capabilities?.sessionModes, routeChanged, viewOnly, terminalControl])
  const sessionModes = useSessionModes(modeTarget)
  const refreshSessionModesRef = useRef(sessionModes.refresh)
  refreshSessionModesRef.current = sessionModes.refresh
  const routeAgentLabel = agentLabel(destinationAgents, targetAgentID)
  const routingSignature = routing
    ? routing.machines.map((machine) => `${machine.machineID}:${machine.agents.map((agent) => `${agent.id}:${agent.backend}`).join(",")}`).join("|")
    : ""
  const working = isActive(conversation)
  // A truly empty native Session has no persisted model to protect yet. In that one state, and for
  // a routed handoff that will create a fresh Session, a verified catalog default is safer than a
  // synthetic "Harness default" choice that some adapters cannot actually execute.
  const conversationHasUserPrompt = Boolean(conversation.initialPrompt?.trim())
    || conversationTurns(conversation).some((turn) => Boolean(turn.prompt?.trim()))
  // JSON.stringify over every turn is far too expensive to repeat on each keystroke. The conversation object
  // identity only changes when the workspace actually reloads or updates the conversation.
  const conversationSignature = useMemo(() => runtimeSignature(conversation), [conversation])

  const persistDraft = useCallback((key: string, value: string) => {
    try {
      if (value) localStorage.setItem(key, value)
      else localStorage.removeItem(key)
    } catch {
      // A private-mode or storage-full browser still keeps the in-memory draft.
    }
  }, [])

  useEffect(() => { feedsRef.current = feeds }, [feeds])
  useEffect(() => { targetAgentIDRef.current = targetAgentID }, [targetAgentID])
  useEffect(() => {
    const timer = window.setTimeout(() => persistDraft(draftStorageKey, draftRef.current), DRAFT_PERSIST_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [draft, draftStorageKey, persistDraft])

  // Leaving the conversation must not lose a draft that the debounce has not written yet.
  useEffect(() => () => persistDraft(draftStorageKey, draftRef.current), [draftStorageKey, persistDraft])

  useEffect(() => {
    setFeeds({})
    feedsRef.current = {}
    setLoading(true)
    setError(null)
    setTranscriptError(null)
    setModelError(null)
    setQuestions([])
    setPermissions([])
    setAttachments([])
    setPendingPrompt(null)
    setAwaitingReplyTurnID(null)
    setReplyPending(false)
    setSentInCurrentView(false)
    setTargetMachineID(routing?.currentMachineID || "")
    setTargetAgentID(currentAgentID)
    routeSelectionTouchedRef.current = false
    setTargetModelKey(currentConversationModelKey)
    observedConversationModelKeyRef.current = currentConversationModelKey
    modelSelectionTouchedRef.current = false
    sendInFlightRef.current = false
    stopInFlightRef.current = false
    attentionInFlightRef.current = 0
    reconcileInFlightRef.current = 0
  }, [conversation.id, routing?.currentMachineID])

  // Re-opening the Session surface retires the "getting started" label for good: it belongs to the
  // moment of a Send the user was watching, not to a turn that was already running when they returned.
  // The pending bubble itself is unaffected - it stays honest about the live turn.
  useEffect(() => {
    setSentInCurrentView(false)
  }, [surfaceViewRevision])

  useEffect(() => {
    if (currentAgentID !== targetAgentIDRef.current && conversation.currentTurn?.id) {
      const nextModelKey = modelKey(conversation.currentTurn.model ?? lastModelForAgent(conversation, currentAgentID))
      setTargetAgentID(currentAgentID)
      routeSelectionTouchedRef.current = false
      setTargetModelKey(nextModelKey)
      observedConversationModelKeyRef.current = nextModelKey
      modelSelectionTouchedRef.current = false
    }
  }, [currentAgentID, conversation.currentTurn?.id])

  // Native Session enrichment is intentionally asynchronous so transcript rendering never waits for
  // model discovery. If the catalog wins that race it may temporarily choose its default. Follow a
  // later verified model from the Session runtime unless the user has already touched the picker;
  // this keeps the control on the Session's real last model without clobbering an explicit choice.
  useEffect(() => {
    const previous = observedConversationModelKeyRef.current
    observedConversationModelKeyRef.current = currentConversationModelKey
    if (!currentConversationModelKey || currentConversationModelKey === previous) return
    if (currentAgentID !== targetAgentIDRef.current || modelSelectionTouchedRef.current) return
    setTargetModelKey(currentConversationModelKey)
  }, [currentAgentID, currentConversationModelKey])

  const loadInitialTarget = useCallback(async (target: SessionTarget): Promise<SessionFeed> => {
    if (lkHistory) {
      const pending = initialReads.current.get(target.sessionID)
      if (pending) return pending
      const request = controller.loadMessagePage(target.config, target.sessionID, target.directory, undefined, INITIAL_PAGE_SIZE, false, true)
        .then((page) => {
          if (initialReads.current.get(target.sessionID) === request) onHistoryPageRef.current?.(target.sessionID, page)
          return page
        })
        .finally(() => {
          if (initialReads.current.get(target.sessionID) === request) initialReads.current.delete(target.sessionID)
        })
      initialReads.current.set(target.sessionID, request)
      return request
    }
    return loadInitialMessageFeed(
      (before, limit) => controller.loadMessagePage(target.config, target.sessionID, target.directory, before, limit, false),
      { initialLimit: INITIAL_PAGE_SIZE, olderLimit: OLDER_PAGE_SIZE, maxOlderPages: INITIAL_HISTORY_BACKFILL_PAGES }
    )
  }, [controller, lkHistory])

  useEffect(() => {
    const generation = ++loadGeneration.current
    let cancelled = false
    const missing = targets.filter((target) => !feedsRef.current[target.sessionID])
    if (missing.length === 0) {
      setLoading(false)
      return
    }
    if (!interactionEnabled) {
      if (Object.keys(feedsRef.current).length === 0) setLoading(true)
      return
    }
    setTranscriptError(null)
    if (Object.keys(feedsRef.current).length === 0) setLoading(true)
    let firstFailure: string | null = null
    void Promise.all(missing.map(async (target) => {
      try {
        const feed = await loadInitialTarget(target)
        if (cancelled || loadGeneration.current !== generation) return
        setFeeds((current) => current[target.sessionID] ? current : { ...current, [target.sessionID]: feed })
      } catch (reason) {
        if (cancelled || loadGeneration.current !== generation) return
        if (isTransportFailure(reason)) onConnectionIssueRef.current?.()
        firstFailure ??= reason instanceof Error ? reason.message : String(reason)
        // Durable Session history can outlive a live transport. Persisted turn outcome/error is the safe
        // fallback; do not invent a transcript association when the Session cannot be read.
      }
    })).finally(() => {
      if (!cancelled && loadGeneration.current === generation) {
        setTranscriptError(firstFailure)
        setLoading(false)
      }
    })
    return () => { cancelled = true }
  }, [targetSignature, loadInitialTarget, interactionEnabled, historyAttempt])

  useEffect(() => {
    if (!lkHistory || !loading) return
    const timer = window.setTimeout(() => setSlowHistory(true), LK_HISTORY_SLOW_MS)
    return () => window.clearTimeout(timer)
  }, [lkHistory, loading, historyAttempt])

  const retryHistory = useCallback(() => {
    // Native HTTP may still be waiting on a body. The retry must start a fresh read,
    // and must not accept either a success or an error from the abandoned attempt.
    loadGeneration.current += 1
    initialReads.current.clear()
    setSlowHistory(false)
    setLoading(true)
    setHistoryAttempt((attempt) => attempt + 1)
  }, [])

  const messagesBySession = useMemo(
    () => Object.fromEntries(Object.entries(feeds).map(([session, feed]) => [session, feed.messages])),
    [feeds]
  )
  // A queued prompt is not part of the conversation until it starts (see queuedPrompts), so its row
  // stays out of the turn timeline; it is the strip above the composer instead.
  const conversationMessages = useMemo(
    () => Object.fromEntries(Object.entries(messagesBySession).map(([session, messages]) => [
      session,
      messages.some((message) => message.info.queued === true) ? messages.filter((message) => message.info.queued !== true) : messages
    ])),
    [messagesBySession]
  )
  const timeline = useMemo(
    () => {
      const messages = buildConversationTimeline(conversation, conversationMessages, agentsByID, lkHistory, turnCompletions)
      if (!lkHistory) return messages
      const session = conversationTurnSessionID(conversation.currentTurn)
      if (!session || !feeds[session]?.hasMore) return messages
      const partial = leadingAssistantMessage(conversationMessages[session], agentsByID[conversation.agentId])
      return partial ? [partial, ...messages] : messages
    },
    [conversationSignature, conversationMessages, agentsByID, feeds, lkHistory, turnCompletions]
  )

  /**
   * What the user just sent, shown from the moment they send it.
   *
   * Sending used to clear the composer and then show nothing until the continuation came back with a
   * turn, at which point the message appeared - and appeared again, remounted, once that turn carried
   * a real id and the timeline's key for its row changed from the run's index to that id. On screen
   * that reads as the message flashing in, being removed and being redrawn. The optimistic row
   * closes the gap: same bubble, same place, keyed once. It stands down the moment the real row
   * exists - either because the text is in the transcript or because a new turn is in the Session runtime, which
   * is what that row is built from - so the two are never on screen together.
   */
  const settledPrompt = pendingPrompt
    && (Boolean(conversation.currentTurn?.id && conversation.currentTurn.id !== pendingPrompt.priorTurnID)
      || timeline.some((message) => message.info.role === "user"
        && message.parts.some((part) => part.type === "text" && part.text?.trim() === pendingPrompt.text)))

  const visibleTimeline = useMemo(() => {
    if (!pendingPrompt || settledPrompt) return timeline
    const id = `work-thread:${conversation.id}:pending-user`
    return [...timeline, {
      info: { id, role: "user", sessionID: `work-thread:${conversation.id}`, time: { created: Date.now() } },
      parts: [
        ...(pendingPrompt.text ? [{ id: `${id}:text`, messageID: id, type: "text", text: pendingPrompt.text }] : []),
        ...pendingPrompt.attachments.map((attachment, index) => ({
          ...attachment,
          id: `${id}:attachment:${index}`,
          messageID: id
        }))
      ],
      taskdesk: { kind: "synthetic-user" as const }
    } as WorkThreadMessage]
  }, [timeline, pendingPrompt, settledPrompt, conversation.id])

  useEffect(() => {
    if (settledPrompt) setPendingPrompt(null)
  }, [settledPrompt])

  /**
   * Prompts the daemon holds behind the running turn, read from the transcript: their rows carry
   * `info.queued` until the daemon starts them. Being the daemon's own record, it is the same after a
   * remount, a reload or on another client, and nothing has to be matched by text. A stale row a
   * merged page might retain cannot outlive the turn, because nothing is queued once nothing runs.
   */
  // Prompts withdrawn with their × that the next transcript read has not dropped yet.
  const [withdrawnPrompts, setWithdrawnPrompts] = useState<ReadonlySet<string>>(() => new Set())
  const queuedPrompts = useMemo<QueuedPromptEntry[]>(() => {
    if (!working) return []
    return Object.values(messagesBySession).flat()
      .filter((message) => message.info.role === "user" && message.info.queued === true && !withdrawnPrompts.has(message.info.id))
      .map((message) => ({
        id: message.info.id,
        text: messageRowText(message),
        attachmentCount: message.parts.filter((part) => part.type === "file" || part.type === "image").length,
        queuedAt: Number(message.info.time?.created) || 0
      }))
      .sort((left, right) => left.queuedAt - right.queuedAt)
  }, [messagesBySession, working, withdrawnPrompts])

  const uncertainDeliverySettled = Boolean(
    uncertainDelivery
    && conversation.currentTurn?.id
    && conversation.currentTurn.id !== uncertainDelivery.priorTurnID
    && conversation.currentTurn.prompt?.trim() === uncertainDelivery.text
  )
  const visibleDraft = uncertainDeliverySettled && draft.trim() === uncertainDelivery?.text ? "" : draft

  useEffect(() => {
    if (!uncertainDelivery || !uncertainDeliverySettled || !conversation.currentTurn?.id) return
    const recovered = uncertainDelivery

    // Transcript identity wins over the transport catch. On mobile the native tail may prove
    // acceptance before fetch surfaces its connection-reset error; deriving visibleDraft above keeps
    // that late catch from resurrecting an already-delivered prompt in the composer for one render.
    setUncertainDelivery(null)
    setAwaitingReplyTurnID(conversation.currentTurn.id)
    setError(null)
    setDraft((current) => {
      if (current.trim() !== recovered.text) return current
      persistDraft(draftStorageKey, "")
      return ""
    })
    setAttachments((current) => current === recovered.attachments ? [] : current)
  }, [uncertainDelivery, uncertainDeliverySettled, conversation.currentTurn?.id, draftStorageKey, persistDraft])

  // Once Send has been accepted, the awaited turn id is the only safe identity for reply state.
  // React can render one more frame with the previous conversation.currentTurn while the native
  // controller has already returned the new turn. Looking at that previous turn is especially bad for
  // OpenCode because it normally has a completed assistant reply, which falsely ends the pending UI.
  const replyTurnID = awaitingReplyTurnID || conversation.currentTurn?.id || null
  const currentTurnHasAssistantSignal = useMemo(() => {
    if (!replyTurnID) return false
    return timeline.some((message) =>
      message.taskdesk?.runId === replyTurnID && assistantMessageHasSignal(message)
    )
  }, [timeline, replyTurnID])

  const replySettling = Boolean(
    awaitingReplyTurnID
    && !currentTurnHasAssistantSignal
    && conversation.status !== "failed"
    && conversation.status !== "cancelled"
  )

  useEffect(() => {
    if (!replyPending) return
    if (
      (awaitingReplyTurnID && currentTurnHasAssistantSignal)
      || conversation.status === "failed"
      || conversation.status === "cancelled"
    ) {
      setReplyPending(false)
    }
  }, [replyPending, awaitingReplyTurnID, currentTurnHasAssistantSignal, conversation.status])

  useEffect(() => {
    if (!awaitingReplyTurnID) return
    if (
      currentTurnHasAssistantSignal
      || conversation.status === "failed"
      || conversation.status === "cancelled"
    ) {
      setAwaitingReplyTurnID(null)
      return
    }
    // Do not clear merely because conversation.currentTurn is temporarily the previous render. The
    // accepted turn id is durable local state and bridges that parent-update gap. A genuinely
    // long-running turn keeps reconciliation indefinitely; once idle, the bounded grace still
    // prevents a stale waiter from surviving forever.
    if (working) return
    const expected = awaitingReplyTurnID
    const timer = window.setTimeout(() => {
      setAwaitingReplyTurnID((current) => current === expected ? null : current)
      setReplyPending(false)
    }, REPLY_SETTLE_IDLE_GRACE_MS)
    return () => window.clearTimeout(timer)
  }, [awaitingReplyTurnID, conversation.status, currentTurnHasAssistantSignal, working])

  const hasMore = Object.values(feeds).some((feed) => feed.hasMore && feed.before)

  const refreshCurrentTail = useCallback(async (sourceConversation?: ConversationRuntime) => {
    const currentConversation = sourceConversation ?? conversationRef.current
    const turn = currentConversation.currentTurn
    const session = conversationTurnSessionID(turn)
    if (!session) return
    // A newly connected live stream can request a reconcile on mount. Let initial discovery
    // render the first page once; live reconciliation continues once that feed is present.
    if (lkHistory && !feedsRef.current[session]) return
    const currentAgents = agentsRef.current
    const agentID = agentForTurn(currentConversation, turn)
    const target: SessionTarget = {
      sessionID: session,
      agentID,
      directory: turn?.directory || currentConversation.directory,
      config: configForAgent(baseConfig, currentAgents, agentID)
    }
    await tailRefreshRef.current(async () => {
      try {
        // A long native turn can put its user boundary beyond the newest raw page. Keep live reads
        // aligned through that prompt so the timeline can attach every later assistant update.
        const page = await loadInitialTarget(target)
        setFeeds((current) => {
          const existing = current[session]
          if (!existing) return { ...current, [session]: { messages: page.messages, before: page.before, hasMore: page.hasMore } }
          const next = mergeLatestMessageFeed(existing, page)
          if (next === existing) return current
          return { ...current, [session]: next }
        })
      } catch (reason) {
        if (isTransportFailure(reason)) onConnectionIssueRef.current?.()
        // Live refresh is opportunistic. The existing transcript remains visible and the slow
        // reconciliation path will retry without clearing or replacing it.
      }
    })
  }, [baseConfig, loadInitialTarget, lkHistory])

  useEffect(() => {
    if (!interactionEnabled || !transcriptRefreshToken) return
    void refreshCurrentTail()
  }, [interactionEnabled, refreshCurrentTail, transcriptRefreshToken])

  const refreshAttention = useCallback(async (sourceConversation?: ConversationRuntime) => {
    if (attentionInFlightRef.current && Date.now() - attentionInFlightRef.current < TAIL_REFRESH_STALL_MS) return
    const currentConversation = sourceConversation ?? conversationRef.current
    const turn = currentConversation.currentTurn
    const session = conversationTurnSessionID(turn)
    if (!session) {
      setQuestions((current) => current.length ? [] : current)
      setPermissions((current) => current.length ? [] : current)
      return
    }
    const currentAgents = agentsRef.current
    const agentID = agentForTurn(currentConversation, turn)
    const config = configForAgent(baseConfig, currentAgents, agentID)
    const directory = turn?.directory || currentConversation.directory
    const attentionStartedAt = Date.now()
    attentionInFlightRef.current = attentionStartedAt
    try {
      const [nextQuestions, nextPermissions] = await Promise.all([
        api.loadQuestions(config, directory).catch(() => []),
        api.loadPermissions(config, directory).catch(() => [])
      ])
      const scopedQuestions = nextQuestions.filter((request) => request.sessionID === session)
      const scopedPermissions = nextPermissions.filter((request) => request.sessionID === session)
      setQuestions((current) => sameRequests(current, scopedQuestions, (before, after) => before.form?.html === after.form?.html)
        ? current : scopedQuestions)
      setPermissions((current) => sameRequests(current, scopedPermissions) ? current : scopedPermissions)
    } finally {
      if (attentionInFlightRef.current === attentionStartedAt) attentionInFlightRef.current = 0
    }
  }, [baseConfig])

  const reconcile = useCallback(async () => {
    if (reconcileInFlightRef.current && Date.now() - reconcileInFlightRef.current < TAIL_REFRESH_STALL_MS) return
    const reconcileStartedAt = Date.now()
    reconcileInFlightRef.current = reconcileStartedAt
    const prior = conversationRef.current
    // Transcript durability and lifecycle status are independent OpenCode streams. Start the
    // selected tail read before status enrichment so a stalled /session/status cannot hide a
    // response that is already persisted in /session/:id/message.
    const tailRefresh = refreshCurrentTail(prior)
    const attentionRefresh = refreshAttention(prior)
    // A harness can change its own mode mid-turn (Claude Code leaves Plan once the plan is accepted).
    // The read never opens the Session, so it is as cheap as the attention read beside it.
    void refreshSessionModesRef.current()
    try {
      const next = await controller.refreshConversation(baseConfig, prior.id)
      if (runtimeSignature(next) !== runtimeSignature(prior) || next.title !== prior.title) {
        onConversationUpdateRef.current(next)
        conversationRef.current = next
      }
    } catch (reason) {
      if (isTransportFailure(reason)) onConnectionIssueRef.current?.()
      // A transient reconcile failure must never clear a valid conversation.
    } finally {
      await Promise.allSettled([tailRefresh, attentionRefresh])
      if (reconcileInFlightRef.current === reconcileStartedAt) reconcileInFlightRef.current = 0
    }
  }, [baseConfig, controller, refreshCurrentTail, refreshAttention])

  useEffect(() => {
    if (!interactionEnabled) return
    void refreshAttention()
    const delay = replySettling ? REPLY_SETTLE_RECONCILE_MS : working ? ACTIVE_RECONCILE_MS : IDLE_RECONCILE_MS
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reconcile()
    }, delay)
    return () => window.clearInterval(timer)
  }, [working, replySettling, reconcile, refreshAttention, interactionEnabled])

  useEffect(() => {
    const wasEnabled = priorInteractionEnabledRef.current
    priorInteractionEnabledRef.current = interactionEnabled
    if (!wasEnabled && interactionEnabled) {
      if (!uncertainDeliveryRef.current) setError(null)
      void reconcile()
    }
  }, [interactionEnabled, reconcile])

  const rememberTurnCompletion = useCallback((id: string, value: NativeTurnCompletion) => {
    setTurnCompletions((previous) => {
      const existing = previous?.get(id)
      if (existing?.stopReason === value.stopReason && existing?.errorMessage === value.errorMessage) return previous
      const next = new Map(previous)
      next.set(id, value)
      if (next.size > 64) next.delete(next.keys().next().value!)
      return next
    })
  }, [])

  useEffect(() => {
    const early = earlyCompletion.current
    const id = conversation.currentTurn?.id
    if (!early || !id || early.priorId === id) return
    earlyCompletion.current = null
    if (early.sessionID === currentSessionID && Date.now() - early.time < 30_000) rememberTurnCompletion(id, early.value)
  }, [conversation.currentTurn?.id, currentSessionID, rememberTurnCompletion])

  useEffect(() => {
    if (!currentTarget) return
    const currentAgents = agentsRef.current
    const profile: SavedServerProfile = {
      id: `thread:${conversation.id}:${currentTarget.agentID}`,
      name: agentLabel(currentAgents, currentTarget.agentID),
      config: currentTarget.config
    }
    const subscription = startTaskDeskSessionLiveRefresh({
      targets: [{ key: profile.id, profile, config: currentTarget.config }],
      getSelected: () => ({ targetKey: profile.id, sessionID: currentTarget.sessionID }),
      onMessage: () => void refreshCurrentTail(),
      onIndex: () => void reconcile(),
      onDetail: () => void refreshAttention(),
      onTurnCompletion: lkHistory ? (value) => {
        const current = conversationRef.current
        if (conversationTurnSessionID(current.currentTurn) !== currentTarget.sessionID) return
        const priorId = current.currentTurn?.id
        // A fast turn can settle before the POST receipt exposes its turn id. Do not assign its
        // completion to the preceding idle turn; attach it when the new id becomes visible.
        if (sendInFlightRef.current && !isActive(current)) {
          earlyCompletion.current = { priorId, sessionID: currentTarget.sessionID, value, time: Date.now() }
        } else if (priorId) rememberTurnCompletion(priorId, value)
      } : undefined,
      minMessageDelay: lkHistory ? 100 : undefined,
      initialFetchOwnsRefresh: lkHistory
    })
    return () => subscription.close()
    // These scalar values identify the native stream. Do not depend on the changing conversation object or
    // callback identities: doing so reopened the OpenCode stream on every reconcile tick.
  }, [conversation.id, currentTarget?.sessionID, currentTarget?.agentID, currentTarget?.directory, refreshCurrentTail, reconcile, refreshAttention, lkHistory, rememberTurnCompletion])

  useEffect(() => {
    const current = ++modelGeneration.current
    setVariantsOnDemand(false)
    setVariantDiscovery(null)
    discoveredVariantsRef.current.clear()
    if (!controlsEnabled) {
      // Do not let a catalog from the last healthy connection make the first reconnect render look
      // writable. Preserve the selected key as preference only; membership is re-verified before the
      // composer is enabled again.
      setModels([])
      setModelsLoading(false)
      setModelError(null)
      return
    }
    if (!targetAgentID || (routing && !selectedRouteMachine)) {
      setModels([])
      setTargetModelKey("")
      setModelError(null)
      return
    }
    setModels([])
    setModelsLoading(true)
    setModelError(null)
    // Native and routed pickers both use the selected harness's current catalog. Historical Session
    // state remains timeline/runtime metadata and cannot reintroduce removed selectable models.
    const scope = routing ? NATIVE_ROUTE_MODEL_SCOPE : (modelScope ?? {})
    const catalogConfig = configForAgent(destinationConfig, destinationAgents, targetAgentID)
    void taskClient.listAgentModels(catalogConfig, targetAgentID, scope).then((catalog) => {
      if (modelGeneration.current !== current) return
      setModels(catalog.models)
      setVariantsOnDemand(catalog.variantsOnDemand === true)
      const prior = !routing || targetMachineID === routing.currentMachineID
        ? lastModelForAgent(conversationRef.current, targetAgentID)
        : null
      const priorKey = modelKey(prior)
      const latestConversation = conversationRef.current
      const latestHasUserPrompt = Boolean(latestConversation.initialPrompt?.trim())
        || conversationTurns(latestConversation).some((turn) => Boolean(turn.prompt?.trim()))
      const mayUseCatalogDefault = !deferModelFallback || routeChanged || !latestHasUserPrompt
      const fallback = mayUseCatalogDefault
        ? catalog.models.find((model) => model.isDefault) || catalog.models[0]
        : latestHasUserPrompt ? provenCopilotAutoDefault(destinationAgent?.backend, catalog.models) || undefined : undefined
      const chosen = catalog.models.find((model) => modelKey(model) === priorKey) || fallback
      const priorNeedsDiscovery = catalog.variantsOnDemand && prior?.variant && catalog.models.some((model) =>
        !model.variant && model.providerID === prior.providerID && model.modelID === prior.modelID)
      setTargetModelKey((currentKey) => {
        if (modelSelectionTouchedRef.current && catalog.models.some((model) => modelKey(model) === currentKey)) return currentKey
        if (priorNeedsDiscovery) return priorKey
        return chosen ? modelKey(chosen) : ""
      })
    }).catch((reason) => {
      if (modelGeneration.current === current) {
        setModels([])
        setTargetModelKey("")
        setModelError(reason instanceof Error ? reason.message : String(reason))
        if (isTransportFailure(reason)) onConnectionIssueRef.current?.()
      }
    }).finally(() => {
      if (modelGeneration.current === current) setModelsLoading(false)
    })
  }, [targetAgentID, targetMachineID, conversation.id, conversation.directory, destinationConfig, modelScopeKey, deferModelFallback, routingSignature, controlsEnabled])

  // Transcript discovery can prove that a Session is not new after the catalog has already returned.
  // Do not re-read the catalog just for that transition: drop only the untouched provisional default
  // and leave explicit user choices and verified native model metadata alone.
  useEffect(() => {
    if (!shouldClearDeferredCatalogDefault({
      deferModelFallback,
      routeChanged,
      hasUserPrompt: conversationHasUserPrompt,
      currentModelKey: currentConversationModelKey,
      selectionTouched: modelSelectionTouchedRef.current,
      selectedModelKey: targetModelKey,
      models,
      backend: destinationAgent?.backend
    })) return
    setTargetModelKey("")
  }, [deferModelFallback, routeChanged, conversationHasUserPrompt, currentConversationModelKey, models, targetModelKey, destinationAgent?.backend])

  // Only a model verified by the current live catalog is sent explicitly. A null selection is
  // intentional: the controller distinguishes it from an omitted field, which means reuse the
  // previous turn's model. Null therefore asks the harness for its current native default and cannot
  // resurrect a persisted provider model that has since been removed.
  const selectedModel = models.find((model) => modelKey(model) === targetModelKey)
  const selectedModelAgent = destinationAgents.find((agent) => agent.id === targetAgentID)
  const modelSelectionRequired = selectedModelAgent?.capabilities?.models === true
  // Existing native Sessions are allowed to keep their harness-owned current model when that exact
  // value cannot be reconstructed. What is not allowed is sending before the live catalog itself has
  // finished loading: a brand-new Codex/PI Session has no safe implicit model at that point.
  const modelCatalogReady = !modelSelectionRequired || (!modelsLoading && models.length > 0)
  const modelBootstrapBlocked = modelSelectionRequired && !modelCatalogReady
  // Sending waits for a verified model; the composer names that wait instead of only going inert.
  const modelWaitLabel = !modelBootstrapBlocked
    ? undefined
    : modelsLoading
      ? t("composer.loadingModels")
      : modelError
        ? t("composer.modelUnavailable")
        : t("composer.waitingForModel")

  async function loadOlder() {
    if (loadingOlder || !interactionEnabled) return
    const olderTargets = targets.filter((target) => feedsRef.current[target.sessionID]?.hasMore && feedsRef.current[target.sessionID]?.before)
    if (olderTargets.length === 0) return
    setLoadingOlder(true)
    try {
      await Promise.all(olderTargets.map(async (target) => {
        const current = feedsRef.current[target.sessionID]
        if (!current?.before) return
        const page = await controller.loadMessagePage(target.config, target.sessionID, target.directory, current.before, OLDER_PAGE_SIZE, false, lkHistory)
        onHistoryPageRef.current?.(target.sessionID, page, current.before)
        setFeeds((feedsNow) => {
          const feed = feedsNow[target.sessionID] ?? current
          const messages = prependOlderMessagePage(feed.messages, page.messages)
          if (messages === feed.messages && page.before === feed.before && page.hasMore === feed.hasMore) return feedsNow
          return {
            ...feedsNow,
            [target.sessionID]: { messages, before: page.before, hasMore: page.hasMore }
          }
        })
      }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoadingOlder(false)
    }
  }

  async function send(continueStoppedTurn = false) {
    const text = continueStoppedTurn ? "continue" : draft.trim()
    const promptAttachments = continueStoppedTurn ? [] : attachments
    const slashMatch = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text)
    const matchedCommand = slashMatch
      ? commands.find((command) => command.name.toLowerCase() === slashMatch[1].toLowerCase())
      : undefined
    const slashCommand = slashMatch && matchedCommand
      ? { name: matchedCommand.name, arguments: (slashMatch[2] || "").trim() }
      : undefined
    // The previous prompt counts as running from the moment it was accepted, including the
    // "getting started" stretch before its first reply arrives.
    const busySinceOpen = working || replySettling || replyPending
    if (
      (!text && !promptAttachments.length)
      || sending
      || sendInFlightRef.current
      || !controlsEnabled
      || (modelBootstrapBlocked && !terminalControl)
      || hasAttention
      || (continueStoppedTurn && (busySinceOpen || routeChanged))
    ) return
    if (busySinceOpen) {
      // Queueing or steering a cross-route handoff behind a running turn has no single owner for the
      // next turn, so route changes keep waiting until this one finishes.
      if (routeChanged) return
      // Attachments only prompt must run as its own turn on every harness, so it keeps waiting.
      if (!text.trim()) return
    }
    sendInFlightRef.current = true
    setSending(true)
    setSentInCurrentView(true)
    setError(null)
    if (!continueStoppedTurn) setDraft("")
    const priorTurnID = conversationRef.current.currentTurn?.id ?? null
    const optimisticPrompt: OptimisticPrompt = { text, priorTurnID, attachments: promptAttachments }
    // From idle a reply is certainly coming, so the prompt and its pending reply show at once. Mid-turn
    // the daemon decides whether the prompt starts, waits in its queue or joins the live turn, and only
    // its answer says which - so nothing stands in for this prompt until it has answered. Guessing
    // from the harness policy here is what used to draw a second "getting started" for a turn that
    // had not begun.
    let midTurn = busySinceOpen
    const presentOptimistically = (show: boolean) => {
      setReplyPending(show)
      setPendingPrompt(show ? optimisticPrompt : null)
    }
    if (!midTurn) presentOptimistically(true)
    setUncertainDelivery(null)
    try {
      const latest = await controller.refreshConversation(baseConfig, conversation.id)
      if (continueStoppedTurn && (isActive(latest) || (latest.currentTurn?.id ?? null) !== priorTurnID)) {
        onConversationUpdateRef.current(latest)
        throw new Error("The chat changed. Check its latest turn before continuing.")
      }
      if (isActive(latest) && !midTurn) {
        // Another client or an external writer is running a turn: the daemon will queue or steer this
        // prompt like any other mid-turn send.
        onConversationUpdateRef.current(latest)
        midTurn = true
        presentOptimistically(false)
      }
      const selectedModelValue = selectedModel
        ? { providerID: selectedModel.providerID, modelID: selectedModel.modelID, variant: selectedModel.variant }
        : null
      if (routeChanged && routing) {
        if (slashCommand) throw new Error("Slash commands stay scoped to the open Session. Send a normal prompt to continue on another harness.")
        await routing.onContinue({
          machineID: targetMachineID,
          agentID: targetAgentID,
          prompt: text,
          attachments: promptAttachments,
          model: selectedModelValue
        })
        localStorage.removeItem(draftStorageKey)
        setAttachments([])
        setPendingPrompt(null)
        setReplyPending(false)
        modelSelectionTouchedRef.current = false
      } else {
        const next = await controller.continueConversation(baseConfig, conversation.id, {
          prompt: text,
          attachments: promptAttachments,
          command: slashCommand,
          agentId: targetAgentID,
          model: selectedModelValue
        })
        if (!continueStoppedTurn) {
          localStorage.removeItem(draftStorageKey)
          setAttachments([])
        }
        modelSelectionTouchedRef.current = false
        // A new current turn means the prompt started (or joined the live turn as one of its own);
        // an unchanged one means the daemon queued it, and its row shows as the queued strip.
        const startedTurn = Boolean(next.currentTurn?.id && next.currentTurn.id !== priorTurnID)
        if (startedTurn) {
          onConversationUpdateRef.current(next)
          conversationRef.current = next
          setAwaitingReplyTurnID(next.currentTurn?.id ?? null)
          if (midTurn) {
            // Joined the live turn (Claude Code steers a prompt into the turn it is running): the
            // work goes on below the prompt, so the reply below it is "working", not starting.
            setSteeredReply(true)
            setReplyPending(true)
          }
          // The tail refresh is coalesced: while a turn streams, every event extends the same drain,
          // so awaiting it held this Send "in flight" for as long as the turn kept writing - the
          // composer stayed locked until the reply ended, which is why a prompt typed meanwhile was
          // only delivered after it and never queued, and a live reply read "getting started". The
          // read is only started; the optimistic row already shows the prompt and its pending reply.
          void refreshCurrentTail(next)
          void refreshAttention(next)
        } else {
          if (!midTurn) presentOptimistically(false)
          // The queued row is already in the daemon transcript; reading the tail shows it as queued.
          // Not awaited, for the same reason as above: the running turn keeps that read draining.
          void refreshCurrentTail(next)
        }
      }
    } catch (reason) {
      const transportFailure = isTransportFailure(reason)
      if (transportFailure) {
        onConnectionIssueRef.current?.()
        if (!continueStoppedTurn) setUncertainDelivery(optimisticPrompt)
      } else {
        setUncertainDelivery(null)
      }
      // The prompt goes back to the composer, so it must also stop standing in for a turn that was
      // never accepted. If transport made acceptance ambiguous, the transcript reconciliation above
      // clears this restored draft only after the exact native turn becomes authoritative. A mid-turn
      // send presented nothing, and the running turn's own pending state is not this send's to clear.
      if (!midTurn) presentOptimistically(false)
      if (!continueStoppedTurn) {
        setDraft((current) => text ? (current ? `${text}
${current}` : text) : current)
        setAttachments(promptAttachments)
      }
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      sendInFlightRef.current = false
      setSending(false)
    }
  }

  /** Withdraw one queued prompt. The running turn is not touched; Stop is what ends it. */
  async function cancelQueuedPrompt(messageID: string) {
    if (!controller.cancelQueuedPrompt || !controlsEnabled) return
    setWithdrawnPrompts((current) => new Set(current).add(messageID))
    try {
      await controller.cancelQueuedPrompt(baseConfig, conversation.id, messageID)
      void refreshCurrentTail()
    } catch (reason) {
      if (isTransportFailure(reason)) onConnectionIssueRef.current?.()
      setWithdrawnPrompts((current) => {
        const next = new Set(current)
        next.delete(messageID)
        return next
      })
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  async function stop() {
    if (stopping || !working || stopInFlightRef.current || !controlsEnabled) return
    stopInFlightRef.current = true
    setStopping(true)
    setReplyPending(false)
    setError(null)
    try {
      const next = await controller.stopConversation(baseConfig, conversation.id)
      onConversationUpdateRef.current(next)
      conversationRef.current = next
      await Promise.all([refreshCurrentTail(next), refreshAttention(next)])
    } catch (reason) {
      if (isTransportFailure(reason)) onConnectionIssueRef.current?.()
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      stopInFlightRef.current = false
      setStopping(false)
    }
  }

  const currentLabel = agentLabel(agents, currentAgentID)
  const attachmentAgent = destinationAgents.find((agent) => agent.id === targetAgentID)
  const attachmentsSupported = !routeChanged && attachmentAgent?.capabilities?.attachments === true
  const routeBlockedByAttachments = routeChanged && attachments.length > 0
  const hasAttention = questions.length > 0 || permissions.length > 0
  // "Getting started" only belongs to a reply this client sent while the user was watching this view
  // of the Session. Returning to a Session that is already working - a re-opened OpenCode turn whose
  // assistant envelope has not landed yet - also enters the preparing state, but it has long since
  // started, so it must read "is working" instead.
  const freshSend = (replyPending || sending) && sentInCurrentView && !steeredReply
  // A send made while a turn runs is not a reply getting started: the daemon may queue it, and the
  // running turn keeps its own state until a new turn actually begins (see send). Counting that
  // in-flight request here flashed "getting started" over a reply that was already streaming.
  // Reopening a running Session reads its transcript first; until it is loaded the running reply is
  // simply not known yet, so it must not be presented as a turn "getting started".
  const preparingReply = replyPending
    || (sending && !working && !replySettling)
    || (!loading && (working || replySettling) && !currentTurnHasAssistantSignal)
  // While a turn runs, only a Send that is itself still in flight blocks the next one: the harness
  // steers or queues every further prompt. That includes the "getting started" stretch: the daemon
  // accepted the previous prompt before replyPending was set, so the turn is already running there.
  // Gating on preparingReply instead locked the composer until the first reply arrived (or until a
  // remount dropped that local state), and again as soon as a prompt was queued.
  const midTurnSendAllowed = (working || replySettling || replyPending) && !sending
  const normalDraft = !!draft.trim() && !draft.trimStart().startsWith("/")
  const nativePolicy = midTurnPromptPolicy(currentAgent)
  const queueSend = Boolean(lk && !routeChanged && midTurnSendAllowed && nativePolicy === "queue")
  const canSteerNow = Boolean(lk && !routeChanged && midTurnSendAllowed && nativePolicy === "steer" && normalDraft)
  const canSchedulePrompt = Boolean(!terminalControl && controlsEnabled && normalDraft && scheduled.delivery && !routeChanged && !attachments.length)
  const selectedSchedule = scheduled.rows.find((row) => row.id === scheduleActions)

  async function saveSchedule(text: string, delay: number | null) {
    if (!controlsEnabled) throw new Error("This chat is view only.")
    if (scheduleSheet === "create" && delay !== null) {
      if (!scheduled.delivery) throw new Error("The timed-message service is no longer available.")
      const original = draft
      if (!scheduleAttempt.current || scheduleAttempt.current.text !== text || scheduleAttempt.current.minutes !== delay) {
        scheduleAttempt.current = { text, minutes: delay, at: Date.now() + delay * 60_000, clientRequestId: crypto.randomUUID(),
          delivery: scheduled.delivery, model: selectedModel ?? conversation.model }
      }
      await scheduled.create(scheduleAttempt.current)
      setDraft((current) => current === original ? "" : current)
    } else if (scheduleSheet && scheduleSheet !== "create") {
      await scheduled.change(scheduleSheet.id, "edit", { text, at: delay === null ? undefined : Date.now() + delay * 60_000 })
    }
    setScheduleSheet(null)
    scheduleAttempt.current = null
  }

  async function changeSchedule(row: ScheduledPrompt, action: "cancel" | "send") {
    if (action === "send" && !controlsEnabled) return
    setScheduleBusy(true)
    setScheduleError("")
    try {
      await scheduled.change(row.id, action)
      setScheduleActions(null)
    } catch (reason) {
      setScheduleError(reason instanceof Error ? reason.message : "The server did not confirm this action.")
    } finally {
      setScheduleBusy(false)
    }
  }
  const pendingAgentLabel = (replyPending || sending) ? agentLabel(destinationAgents, targetAgentID) : currentLabel
  // The pending bubble is the reply that is coming, so it wears the identity of the agent that is
  // about to answer rather than the one that answered last.
  const pendingAgentBackend = ((replyPending || sending) ? destinationAgents.find((agent) => agent.id === targetAgentID) : currentAgent)?.backend
  // Preparation is rendered by the exact same generic pending bubble for every harness. OpenCode can
  // publish an empty assistant envelope early, but that transport detail must not replace the shared
  // waiting UX. The real assistant bubble takes over only once it contains reasoning/text/tool activity.
  const liveTurnID = (working || replySettling) && !hasAttention && currentTurnHasAssistantSignal
    ? replyTurnID || undefined
    : undefined
  const presentedTimeline = useMemo(() => {
    const turnID = replyTurnID
    if (!preparingReply || !turnID) return visibleTimeline
    return visibleTimeline.filter((message) =>
      !(message.info.role === "assistant"
        && message.taskdesk?.runId === turnID
        && !assistantMessageHasSignal(message))
    )
  }, [visibleTimeline, preparingReply, replyTurnID])

  const voiceEnabled = Boolean(lk && currentAgent?.backend === "omp")
  const readVoiceReply = useCallback((message: WorkThreadMessage) => {
    const text = replyPlainText(message)
    if (text) void speakReply(text).catch((error: unknown) => setError(error instanceof Error ? error.message : "Read-aloud unavailable."))
  }, [])
  const voicedReply = useRef<{ id: string; hydrated: boolean }>({ id: "", hydrated: false })
  useEffect(() => {
    if (!voiceEnabled || loading || working || replySettling || hasAttention) return
    let latest: WorkThreadMessage | undefined
    for (let index = presentedTimeline.length - 1; index >= 0; index--) {
      const entry = presentedTimeline[index]
      if (entry.info.role === "assistant" && entry.parts.some((p) => p.type === "text" && p.text?.trim())) { latest = entry; break }
    }
    if (latest && voicedReply.current.hydrated && voicedReply.current.id !== latest.info.id && lk?.autoRead && !lk.live && !document.hidden) readVoiceReply(latest)
    voicedReply.current = { id: latest?.info.id || "", hydrated: true }
  }, [voiceEnabled, loading, working, replySettling, hasAttention, presentedTimeline, lk?.autoRead, lk?.live, readVoiceReply])
  useEffect(() => {
    if (!voiceEnabled) return
    const hide = () => { if (document.hidden) stopReplySpeech() }
    document.addEventListener("visibilitychange", hide)
    return () => { document.removeEventListener("visibilitychange", hide); stopReplySpeech() }
  }, [voiceEnabled])

  const voiceTurn = useRef<{ id: string; resolve: (text: string) => void } | null>(null)
  async function sendLiveTurn(prompt: string, signal: AbortSignal, accepted: () => void): Promise<string> {
    if (!voiceEnabled || !controlsEnabled || loading || modelBootstrapBlocked || routeChanged || hasAttention
      || working || replySettling || replyPending || sendInFlightRef.current || voiceTurn.current) {
      throw new Error("This OMP chat is not ready for a new turn. Return to the chat to check its status.")
    }
    sendInFlightRef.current = true
    setSending(true)
    setError(null)
    try {
      const current = await controller.refreshConversation(baseConfig, conversation.id)
      signal.throwIfAborted()
      if (isActive(current)) throw new Error("This OMP chat is still working. Wait until it finishes before opening Live.")
      const next = await controller.continueConversation(baseConfig, conversation.id, {
        prompt,
        agentId: currentAgentID,
        model: selectedModel ?? current.model
      })
      onConversationUpdateRef.current(next)
      conversationRef.current = next
      void refreshCurrentTail(next)
      void refreshAttention(next)
      const turn = next.currentTurn?.id
      if (!turn || turn === current.currentTurn?.id) throw new Error("The prompt did not start a new turn. Return to chat to check whether it is queued.")
      if (signal.aborted) return ""
      accepted()
      setAwaitingReplyTurnID(turn)
      setSentInCurrentView(true)
      const { promise, resolve } = Promise.withResolvers<string>()
      voiceTurn.current = { id: turn, resolve }
      const detach = () => resolve("")
      signal.addEventListener("abort", detach, { once: true })
      return promise.finally(() => {
        signal.removeEventListener("abort", detach)
        if (voiceTurn.current?.id === turn) voiceTurn.current = null
      })
    } catch (reason) {
      if (signal.aborted) return ""
      if (isTransportFailure(reason)) {
        onConnectionIssueRef.current?.()
        throw new Error("Could not confirm delivery. Check the chat before repeating this request.")
      }
      throw reason
    } finally {
      sendInFlightRef.current = false
      setSending(false)
    }
  }
  useEffect(() => {
    const pending = voiceTurn.current
    if (!pending) return
    if (hasAttention && conversation.currentTurn?.id === pending.id) {
      pending.resolve("The coding agent needs your input. Return to the chat to answer its request.")
      return
    }
    const turn = conversationTurns(conversation).find(({ id }) => id === pending.id)
    if (!turn || turn.status === "starting" || turn.status === "running") return
    if (turn.status === "cancelled" || turn.status === "failed") {
      pending.resolve("The coding turn did not finish. Open the chat for details.")
      return
    }
    const text = nativeLiveReply(timeline, pending.id)
    if (text) pending.resolve(text)
  }, [conversation, hasAttention, timeline])

  const waitingLabel = hasAttention
    ? "Waiting for your input"
    : freshSend
      ? `${pendingAgentLabel} is getting started`
      : `${currentLabel} is working`
  const conversationStateLabel = modelWaitLabel ?? waitingLabel
  const modelRequest = lk?.modelRequest

  /**
   * Exactly one row, on exactly one bubble.
   *
   * A turn id is on every row the turn produced, the synthetic user message included, so matching on
   * the id alone put the status row inside the user's own bubble as well as the reply's. The status
   * of a turn belongs to the reply, so the role is part of the match - and `liveTurnID` is already
   * mutually exclusive with the pending bubble, which is the only other place this row can appear.
   */
  const continueTurnId = conversation.currentTurn?.id
  const continueDisabled = Boolean(working || replySettling || replyPending || hasAttention || routeChanged || sending || !controlsEnabled || modelBootstrapBlocked)
  const resumeStoppedTurn = useRef<() => void>(() => undefined)
  resumeStoppedTurn.current = () => { void send(true) }
  const onContinueStoppedTurn = useCallback(() => resumeStoppedTurn.current(), [])
  const renderWorkThreadMessage = useCallback((row: MessageEnvelope) => {
    const message = row as WorkThreadMessage
    const activity = liveTurnID && message.info.role === "assistant" && message.taskdesk?.runId === liveTurnID ? waitingLabel : undefined
    return <WorkThreadBubble key={message.info.id} message={message} activity={activity} lk={lkHistory}
      onContinue={message.taskdesk?.stop && message.taskdesk.runId === continueTurnId ? onContinueStoppedTurn : undefined}
      continueDisabled={message.taskdesk?.stop ? continueDisabled : undefined}
      read={voiceEnabled ? readVoiceReply : undefined} />
  }, [liveTurnID, waitingLabel, lkHistory, voiceEnabled, readVoiceReply,
    continueTurnId, continueDisabled, onContinueStoppedTurn])

  useEffect(() => {
    onAttentionChangeRef.current?.(hasAttention)
  }, [hasAttention])

  useEffect(() => {
    if (error && document.documentElement.dataset.skin === "compact") setStickyError(error)
  }, [error])

  useEffect(() => {
    if (!controlsOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setControlsOpen(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [controlsOpen])

  useEffect(() => {
    if (!modelRequest || viewOnly) return
    setControlsOpen(true)
    if (modeTarget) void sessionModes.open()
    // Only an explicit action from the chat menu should open the picker.
  }, [modelRequest])

  // The composer footer is a narrow, clipped box, so the card is fixed to the viewport and sits
  // just above the composer shell.
  useEffect(() => {
    if (!controlsOpen) return
    const place = () => {
      const shell = effortAnchorRef.current?.closest(".uw-composer-shell")
      if (shell) setEffortCardBottom(window.innerHeight - shell.getBoundingClientRect().top + 8)
    }
    place()
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [controlsOpen])

  const catalogDefaultModel = models.find((model) => model.isDefault && !model.variant) || models.find((model) => !model.variant)
  const selectedModelKey = targetModelKey
    || (currentModelForPicker ? modelOptionKey(currentModelForPicker) : "")
    || (catalogDefaultModel ? modelOptionKey(catalogDefaultModel) : "")
  const [selProvider, selModel, selVariant] = selectedModelKey.split("|")
  const effortOptions = selProvider && selModel
    ? models.filter((model) => model.providerID === selProvider && model.modelID === selModel)
    : []
  const effortLookupKey = JSON.stringify([selProvider, selModel])
  const hasEffort = effortOptions.some((model) => Boolean(model.variant))
  const canDiscoverEffort = variantsOnDemand && !modelsLoading && !hasEffort && effortOptions.length > 0
    && (controlsOpen || Boolean(selVariant))
  useEffect(() => {
    if (!canDiscoverEffort || discoveredVariantsRef.current.has(effortLookupKey)) return
    const generation = modelGeneration.current
    const scope = routing ? NATIVE_ROUTE_MODEL_SCOPE : (modelScope ?? {})
    const config = configForAgent(destinationConfig, destinationAgents, targetAgentID)
    let active = true
    setVariantDiscovery({ key: effortLookupKey })
    void taskClient.listAgentModels(config, targetAgentID, {
      ...scope,
      model: { providerID: selProvider, modelID: selModel }
    }).then(({ models: modelOptions }) => {
      if (!active || generation !== modelGeneration.current) return
      discoveredVariantsRef.current.add(effortLookupKey)
      const variants = modelOptions.filter((option) => option.variant)
      if (variants.length) setModels((current) => [...current, ...variants])
      setVariantDiscovery(null)
    }).catch(() => {
      if (active && generation === modelGeneration.current) setVariantDiscovery({ key: effortLookupKey, error: true })
    })
    return () => { active = false }
  }, [canDiscoverEffort, effortLookupKey, selProvider, selModel, targetAgentID, targetMachineID, conversation.id, destinationConfig, modelScopeKey])
  const effortLookup = canDiscoverEffort && !discoveredVariantsRef.current.has(effortLookupKey)
  const effortLookupFailed = effortLookup && variantDiscovery?.key === effortLookupKey && variantDiscovery.error
  const effortIndex = Math.max(0, effortOptions.findIndex((option) => modelOptionKey(option) === selectedModelKey))
  const effortLabel = effortOptions[effortIndex]?.variantName || effortOptions[effortIndex]?.variant || t("card.default")
  const selectedModelName = models.find((model) => modelOptionKey(model) === selectedModelKey)?.modelName
    || effortOptions[0]?.modelName
    || (currentModelForPicker?.modelID && currentModelForPicker.modelID !== "default" ? currentModelForPicker.modelID : "Harness default")
  const modelControlsDisabled = !controlsEnabled || working || replyPending || sending || modelsLoading || !targetAgentID
  const harnessChoiceDisabled = !controlsEnabled || working || replyPending || sending || modelBootstrapBlocked || destinationAgents.length === 0
  const selectTargetAgent = (agentID: string) => {
    modelGeneration.current += 1
    modelSelectionTouchedRef.current = false
    routeSelectionTouchedRef.current = agentID !== currentAgentID
    setModels([])
    setModelError(null)
    setTargetModelKey("")
    setTargetAgentID(agentID)
  }
  const statePill = <ConversationStatePill working={working || replyPending || sending || replySettling || modelBootstrapBlocked} attention={hasAttention} workingLabel={conversationStateLabel} startedAt={sending || modelBootstrapBlocked ? undefined : conversation.currentTurn?.startedAt} status={conversation.status} detail={conversation.error?.message || undefined} listeningLabel={conversation.backgroundWork ? t("sf.statusListening", { count: conversation.backgroundWork }) : undefined} />
  const loadFullToolPart = useCallback(async (source: NonNullable<MessagePart["lkSource"]>) => {
    const owner = targets.find((target) => target.sessionID === source.sessionID)
    if (!owner) throw new Error("This tool output no longer belongs to an open session.")
    const full = await api.loadToolPart(owner.config, source, owner.directory)
    if (full?.id !== source.partID || full.type !== "tool" || full.lkTruncated) throw new Error("The bridge did not return this tool output.")
    return full
  }, [targets])
  const attentionCards = (
    <WorkThreadAttention
      config={currentTarget?.config || configForAgent(baseConfig, agents, currentAgentID)}
      directory={currentTarget?.directory || conversation.directory}
      questions={questions}
      permissions={permissions}
      onResolved={async () => { await refreshAttention(); await reconcile() }}
    />
  )

  return (
    <div className="tdw-work-thread-conversation">
      {takeoverReason ? (
        <TakeoverControl reason={takeoverReason} takingBack={takingBack} onTakeBack={takeBack} />
      ) : null}
      {activityTarget && takeoverReceipt?.sessionID === activityTarget.sessionID ? (
        <div className="tdw-conversation-event" role="status">
          <span>CTO answered at {new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" })
            .format(takeoverReceipt.time)} (takeover)</span>
        </div>
      ) : null}
      {!lk ? <div className="tdw-conversation-toolbar tdw-session-bar">
        <div className={`tdw-agent-control${routing ? " routed" : ""}`}>
          <label title={`${routing ? t("card.harness") : "Continue with"}: ${agentLabel(destinationAgents, targetAgentID)}`}>
            {harnessIconUrl(destinationAgent?.backend)
              ? <img className="tdw-bar-field-icon" src={harnessIconUrl(destinationAgent?.backend)} alt="" />
              : null}
            <span>{routing ? t("card.harness") : "Continue with"}</span>
            {/* Desktop draws the chosen harness as text and opens its own menu (styled like Mode and
                Model) from a transparent button over the whole field; phones keep the native select. */}
            <b className="tdw-bar-value" aria-hidden="true">{agentLabel(destinationAgents, targetAgentID)}</b>
            <i className="tdw-bar-chevron" aria-hidden="true"><ChevronDownIcon size={12} /></i>
            <HarnessMenu
              agents={destinationAgents}
              value={targetAgentID}
              label={routing ? t("card.harness") : "Continue with"}
              disabled={harnessChoiceDisabled}
              onChange={selectTargetAgent}
            />
            <select value={targetAgentID} disabled={harnessChoiceDisabled} onChange={(event) => selectTargetAgent(event.target.value)}>
              {destinationAgents.map((agent) => <option value={agent.id} key={agent.id}>{agent.label}</option>)}
            </select>
          </label>
          <label className={`tdw-model-control${modelError ? " unavailable" : ""}`} title={modelError ? `Model catalog unavailable. Sending is paused until a model can be verified. ${modelError}` : undefined}>
            <SparkIcon size={13} className="tdw-bar-field-icon" />
            <span>{t("card.model")}</span>
            <ModelPicker compact models={models} value={targetModelKey} currentModel={currentModelForPicker} onChange={(value) => {
              modelSelectionTouchedRef.current = true
              setTargetModelKey(value)
            }} disabled={modelControlsDisabled} loading={modelsLoading} placeholder={modelBootstrapBlocked ? (modelError ? "Model unavailable" : t("composer.loadingModels")) : deferModelFallback ? "Harness default" : undefined} unavailableHint={modelError || undefined} />
            {modelError ? <small className="tdw-field-note" title={modelError}>Model catalog unavailable. Sending is paused until a model can be verified.</small> : null}
          </label>
        </div>
        {modeTarget ? <SessionModeMenu modes={sessionModes} disabled={!interactionEnabled} /> : null}
        {toolbarAccessory}
        <ConversationStatePill working={working || replyPending || sending || replySettling || modelBootstrapBlocked} attention={hasAttention} workingLabel={conversationStateLabel} startedAt={sending || modelBootstrapBlocked ? undefined : conversation.currentTurn?.startedAt} status={conversation.status} detail={conversation.error?.message || undefined} listeningLabel={conversation.backgroundWork ? t("sf.statusListening", { count: conversation.backgroundWork }) : undefined} />
      </div> : null}

      {routeChanged ? (
        <div className={`tdw-route-preview${sending ? " active" : ""}${routeBlockedByAttachments ? " blocked" : ""}`} role="status" aria-live="polite">
          <span>{sending ? "Creating linked Session…" : "Next message will continue in"}</span>
          <strong>{routeAgentLabel}</strong>
          <small>{routeBlockedByAttachments
            ? "Remove the attached images before continuing on another harness."
            : sending
              ? "A new native Session on this machine is linked before this prompt is delivered."
              : "The current Session stays here. Nothing changes until you send."}</small>
        </div>
      ) : null}

      {!interactionEnabled ? (
        <div className="tdw-connection-notice" role="status" aria-live="polite">
          Reconnecting to machine… The Session stays open and controls resume automatically.
        </div>
      ) : null}

      {viewOnly ? <div className="tdw-connection-notice" role="status">
        {writeAccess === "terminal" ? "Live in terminal — view only. Run /collab on the PC to share control." : "OMP ownership could not be checked — view only"}
      </div> : null}
      {terminalControl ? <div className="tdw-connection-notice" role="status">
        Live in the PC terminal via OMP Collab. Send a message or answer an open request here. Slash commands and model changes stay on the PC.
      </div> : null}

      {!lk && !viewOnly ? attentionCards : null}

      {(error || stickyError) ? <div className="tdw-chat-error" role="alert"><span>{error || stickyError}</span><button type="button" onClick={() => { setError(null); setStickyError(null) }} aria-label={t("action.dismiss")}>×</button></div> : null}

      <LkToolOutput.Provider value={lk ? loadFullToolPart : null}><TaskDeskConversation
        messages={presentedTimeline}
        agentLabel={pendingAgentLabel}
        agentBackend={pendingAgentBackend}
        loading={loading}
        slowHistory={lkHistory && loading && slowHistory}
        onRetryHistory={lkHistory ? retryHistory : undefined}
        ready={!loading}
        waiting={working || replySettling}
        workingLabel={waitingLabel}
        showWaitingIndicator={false}
        hasMore={hasMore}
        loadingOlder={loadingOlder}
        onLoadOlder={loadOlder}
        draft={visibleDraft}
        onDraftChange={(next) => { setDraft(next); takeBack() }}
        commands={terminalControl ? [] : commands}
        attachments={attachments}
        attachmentsSupported={attachmentsSupported}
        beforeComposer={lk && hasAttention && !viewOnly ? attentionCards : undefined}
        focusComposer={lk?.focusComposer}
        compactComposer={Boolean(lk)}
        dictation={voiceEnabled && !hasAttention ? <DictationControl language={dictationLanguage} disabled={!controlsEnabled}
          onText={(text) => setDraft((draft) => appendDictation(draft, text))} /> : undefined}
        queueSend={queueSend}
        steerSend={canSteerNow}
        sendOptions={canSchedulePrompt ? <button type="button" className="lk-send-options" aria-label="Message delivery options"
          aria-haspopup="dialog" aria-expanded={deliveryMenu} onClick={() => setDeliveryMenu(true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m5 9 7 7 7-7" /></svg>
        </button> : undefined}
        scheduledPrompts={hasSchedules && !viewOnly ? scheduled.rows.map((row) => (
          <button type="button" className="uw-queued-prompt lk-scheduled-row" key={row.id} title={row.text}
            aria-haspopup="dialog" onClick={() => { setScheduleError(""); setScheduleActions(row.id) }}>
            <span className="uw-queued-prompt-badge">{row.status === "scheduled" ? "Scheduled" : row.status === "sending" ? "Sending" : row.status === "uncertain" ? "Check chat" : "Not sent"}</span>
            <span className="uw-queued-prompt-text">{row.text}</span>
            {row.status === "scheduled" ? <small>{scheduledCountdown(row.at, scheduleNow)}</small> : null}
            <span aria-hidden="true">⋯</span>
          </button>
        )) : undefined}
        loadOlderOnScroll={lkHistory}
        composerAccessory={(
          <div className="tdw-effort-anchor" ref={effortAnchorRef}>
            {!lk ? <span className="tdw-composer-status">{statePill}</span> : null}
            <button
              type="button"
              className={`uw-button tdw-controls-trigger${modeTarget && sessionModes.current?.unrestricted ? " mode-unrestricted" : ""}`}
              aria-haspopup="dialog"
              aria-expanded={controlsOpen && !viewOnly}
              disabled={viewOnly || terminalControl}
              title={`${t("card.model")}: ${effortOptions.length > 1 ? `${selectedModelName} · ${effortLabel}` : selectedModelName}${modeTarget && sessionModes.current ? ` · ${t("mode.label")}: ${sessionModes.current.name}` : ""}`}
              onClick={() => {
                const next = !controlsOpen
                setControlsOpen(next)
                if (next && modeTarget) void sessionModes.open()
              }}
            >
              {/* Two labelled parts, so the reasoning level ("Default", "High") is never read as the
                  permission mode: a spark for the model or its effort, a shield for the mode. */}
              <span className="tdw-controls-part tdw-controls-model">
                {!lk ? <SparkIcon size={12} className="tdw-controls-part-icon" /> : null}
                <span>{lk ? selectedModelName : effortOptions.length > 1 ? effortLabel : selectedModelName}</span>
              </span>
              {modeTarget && sessionModes.current ? (
                <span className="tdw-controls-part tdw-controls-mode">
                  <ShieldIcon size={12} className="tdw-controls-part-icon" />
                  <span>{sessionModes.current.name}</span>
                </span>
              ) : null}
              <ChevronDownIcon size={13} />
            </button>
            {controlsOpen && !viewOnly ? (
              <>
                <button type="button" className="tdw-controls-backdrop" aria-label={t("action.close")} onClick={() => setControlsOpen(false)} />
                <div className={`tdw-effort-card${modelControlsDisabled ? " locked" : ""}`} role="dialog" aria-label={t("card.title")} data-harness={destinationAgent?.backend || undefined} style={effortCardBottom === null ? undefined : { bottom: effortCardBottom }}>
                  <div className="tdw-effort-card-head">
                    <label className="tdw-effort-card-agent" title={agentLabel(destinationAgents, targetAgentID)}>
                      {harnessIconUrl(destinationAgent?.backend)
                        ? <img src={harnessIconUrl(destinationAgent?.backend)} alt="" />
                        : <span>{agentLabel(destinationAgents, targetAgentID).slice(0, 2)}</span>}
                      {destinationAgents.length > 1 ? <ChevronDownIcon size={11} /> : null}
                      <select
                        aria-label={t("card.harness")}
                        value={targetAgentID}
                        disabled={destinationAgents.length < 2 || !interactionEnabled || working || replyPending || sending || modelBootstrapBlocked}
                        onChange={(event) => {
                          modelGeneration.current += 1
                          modelSelectionTouchedRef.current = false
                          routeSelectionTouchedRef.current = event.target.value !== currentAgentID
                          setModels([])
                          setModelError(null)
                          setTargetModelKey("")
                          setTargetAgentID(event.target.value)
                        }}
                      >
                        {destinationAgents.map((agent) => <option value={agent.id} key={agent.id}>{agent.label}</option>)}
                      </select>
                    </label>
                    <div className="tdw-effort-card-title">
                      <strong>{effortOptions.length > 1 ? effortLabel : t("card.effort")}</strong>
                      <ModelPicker compact models={models} value={targetModelKey} currentModel={currentModelForPicker} onChange={(value) => {
                        modelSelectionTouchedRef.current = true
                        setTargetModelKey(value)
                      }} disabled={modelControlsDisabled} loading={modelsLoading} placeholder={selectedModelName} unavailableHint={modelError || undefined} searchOnDemand />
                    </div>
                    <button
                      type="button"
                      className="tdw-effort-card-reset"
                      aria-label={t("card.reset")}
                      title={t("card.reset")}
                      disabled={modelControlsDisabled || effortOptions.length < 2}
                      onClick={() => {
                        setEffortResetSpin((count) => count + 1)
                        const base = effortOptions.find((option) => !option.variant) || effortOptions[0]
                        if (!base) return
                        modelSelectionTouchedRef.current = true
                        setTargetModelKey(modelOptionKey(base))
                      }}
                    >
                      <span key={effortResetSpin} className={effortResetSpin ? "tdw-spin-once" : undefined}><RefreshIcon size={15} /></span>
                    </button>
                  </div>
                  {modelControlsDisabled && (working || replyPending || sending) ? (
                    <p className="tdw-effort-card-note">{t("card.locked", { agent: agentLabel(destinationAgents, targetAgentID) })}</p>
                  ) : null}
                  {effortOptions.length > 1 ? (
                    <div className="tdw-effort-slider" style={{ "--effort-ratio": effortIndex / (effortOptions.length - 1) } as CSSProperties}>
                      <div className="tdw-effort-fill" aria-hidden="true" />
                      <div className="tdw-effort-dots" aria-hidden="true">
                        {effortOptions.map((option, index) => <i key={modelOptionKey(option)} className={index <= effortIndex ? "passed" : ""} />)}
                      </div>
                      <div className="tdw-effort-knob" aria-hidden="true" />
                      <input
                        type="range"
                        min={0}
                        max={effortOptions.length - 1}
                        step={1}
                        value={effortIndex}
                        disabled={modelControlsDisabled}
                        aria-label={t("card.effort")}
                        aria-valuetext={effortLabel}
                        onChange={(event) => {
                          const option = effortOptions[Number(event.target.value)]
                          if (!option) return
                          modelSelectionTouchedRef.current = true
                          setTargetModelKey(modelOptionKey(option))
                        }}
                      />
                    </div>
                  ) : (
                    <p className="tdw-effort-card-note">{effortLookupFailed ? "Could not load reasoning levels" : effortLookup ? "Loading reasoning levels…" : t("card.noEffort")}</p>
                  )}
                  {modeTarget && !(sessionModes.state?.loaded && sessionModes.state.modes.length === 0) ? (
                    <section className="tdw-effort-card-modes" aria-label={t("mode.title")}>
                      <strong>{t("mode.title")}</strong>
                      <SessionModeList modes={sessionModes} disabled={!interactionEnabled} />
                    </section>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        )}
        onAttachmentsChange={setAttachments}
        onAttachmentError={setError}
        onSend={send}
        // A prompt steered into the running turn adds no "reply" bubble of its own: the turn keeps
        // showing its work where it is, and what it says next lands below the prompt.
        sending={preparingReply && !steeredReply}
        canSendWhileWaiting={midTurnSendAllowed && !routeChanged}
        sendDisabled={!controlsEnabled || hasAttention || routeBlockedByAttachments || (modelBootstrapBlocked && !terminalControl)}
        composerDisabled={!controlsEnabled || (modelBootstrapBlocked && !terminalControl)}
        composerBusyLabel={controlsEnabled && !terminalControl ? modelWaitLabel : undefined}
        onStop={working && controlsEnabled ? stop : undefined}
        stopping={stopping}
        placeholder={`Message ${agentLabel(destinationAgents, targetAgentID)}…`}
        emptyText={viewOnly ? "No transcript has been saved for this chat yet."
          : lk ? "Send a message to start this chat." : "Start the conversation. You can continue with another coding agent at any time."}
        transcriptError={transcriptError || undefined}
        queuedPrompts={queuedPrompts}
        onCancelQueuedPrompt={controller.cancelQueuedPrompt && controlsEnabled ? cancelQueuedPrompt : undefined}
        footerHint={hasAttention
          ? "Your input is required before the agent can continue"
          : modelBootstrapBlocked && !terminalControl
            ? modelWaitLabel
            : working
              ? queueSend
                ? "Queue waits for the current reply."
                : midTurnPromptPolicy(attachmentAgent) === "steer"
                ? "New messages are delivered live into the running task"
                : "New messages are queued and start when the current reply finishes"
              : replySettling
                ? !queueSend && midTurnPromptPolicy(attachmentAgent) === "steer"
                  ? "New messages are delivered live into the running task"
                  : "Waiting for the completed reply to become available…"
                : undefined}
        renderMessage={renderWorkThreadMessage}
      /></LkToolOutput.Provider>
      {deliveryMenu && scheduled.delivery && !viewOnly ? <LkSheet title="Message delivery" kind="menu" onClose={() => setDeliveryMenu(false)}>
        <div className="lk-chat-actions">
          <button type="button" onClick={() => { setDeliveryMenu(false); void send() }}>
            {queueSend ? "Queue" : canSteerNow ? "Steer" : "Send"}
          </button>
          {canSchedulePrompt ? <button type="button" onClick={() => { setDeliveryMenu(false); setScheduleSheet("create") }}>
            {scheduled.delivery === "steer" ? "Steer in…" : "Send in…"} <small>Choose a time</small>
          </button> : null}
        </div>
      </LkSheet> : null}
      {scheduleSheet && !viewOnly ? <ScheduledPromptSheet key={scheduleSheet === "create" ? "new" : scheduleSheet.id}
        original={scheduleSheet === "create" ? draft : scheduleSheet.text}
        dueAt={scheduleSheet === "create" ? undefined : scheduleSheet.at}
        delivery={scheduleSheet === "create" ? scheduled.delivery ?? nativePolicy : scheduleSheet.delivery}
        save={saveSchedule} close={() => { setScheduleSheet(null); scheduleAttempt.current = null }} /> : null}
      {selectedSchedule && !viewOnly ? <LkSheet title="Scheduled message" kind="menu" onClose={() => setScheduleActions(null)} busy={scheduleBusy}>
        <p className="lk-schedule-message">{selectedSchedule.text}</p>
        {selectedSchedule.status === "uncertain" ? <p>Delivery could not be confirmed. Check this chat before sending again.</p> : null}
        {selectedSchedule.status === "failed" ? <p>The server could not deliver this message.</p> : null}
        {selectedSchedule.status === "sending" ? <p>Delivery has started.</p> : null}
        <div className="lk-chat-actions">
          {selectedSchedule.status === "scheduled" ? <>
            <button type="button" onClick={() => { setScheduleActions(null); setScheduleSheet(selectedSchedule) }} disabled={scheduleBusy}>Edit schedule</button>
            <button type="button" onClick={() => void changeSchedule(selectedSchedule, "send")} disabled={scheduleBusy}>Send now</button>
          </> : null}
          {selectedSchedule.status !== "sending" ? <button type="button" className="danger" onClick={() => void changeSchedule(selectedSchedule, "cancel")} disabled={scheduleBusy}>
            {selectedSchedule.status === "scheduled" ? "Cancel schedule" : "Dismiss"}
          </button> : null}
        </div>
        {scheduleError ? <p role="alert" className="lk-inline-error">{scheduleError}</p> : null}
      </LkSheet> : null}
      {voiceEnabled && lk?.live ? <LiveVoiceScreen {...lk.live} language={dictationLanguage} send={sendLiveTurn} /> : null}
    </div>
  )
}

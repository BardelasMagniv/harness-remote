import { useEffect, useRef, useState } from "react"
import { api } from "../api"
import { matchingAttentionResolution, type AttentionOutcome, type AttentionReply } from "../attention-decision"
import { MachineHttpError } from "../machine-request-error"
import { discoverMachine, recordApprovalDecision, type ApprovalDecisionIdentity } from "../machineClient"
import { permissionExecutionContext } from "../native-session-attention-notifications"
import { classifyNativeSessionAttention } from "../native-session-attention"
import { isLkApprovalsConnection } from "../lk/machines"
import type { NeedsYouCopy } from "../lk/needs-you-copy"
import { Capacitor } from "@capacitor/core"
import type { AcpQuestionAnswer, PermissionRequest, QuestionRequest, ServerConfig } from "../types"
import { AcpQuestionForm } from "./acp-question-form"

type Props = {
  config: ServerConfig
  directory: string
  questions: QuestionRequest[]
  permissions: PermissionRequest[]
  approvalIdentity?: ApprovalDecisionIdentity
  inline?: {
    copy: NeedsYouCopy
    approvalsConnection: boolean
    disabled?: boolean
    onOutcome: (outcome: AttentionOutcome) => void
  }
  onResolved: () => Promise<void> | void
}

type AnswerMap = Record<string, string[]>
type CustomMap = Record<string, string>

const ATTENTION_RESOLUTION_SETTLE_MS = 900
const ELEVATION_DETAILS = /^http:\/\/100\.113\.127\.95:5905\/details\/(elev-[a-f0-9]{32})\/([a-f0-9]{64})$/

function answerKey(requestID: string, index: number): string {
  return `${requestID}:${index}`
}

function permissionExplanation(request: PermissionRequest): string | undefined {
  for (const key of ["reason", "description", "message"]) {
    const value = request.metadata?.[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

const HARNESS_LABELS: Record<string, string> = {
  opencode: "OpenCode",
  opencode2: "OpenCode 2",
  omp: "Oh My Pi",
  pi: "PI",
  claude: "Claude Code",
  codex: "Codex",
  copilot: "GitHub Copilot",
  mimo: "MiMo Code",
  deepseek: "DeepSeek",
  antigravity: "Google Antigravity"
}

function harnessName(config: ServerConfig): string {
  const id = config.agentId || config.backend
  return HARNESS_LABELS[id] || id
}

function baseName(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || value
}

function samePath(left: string, right: string): boolean {
  return left.replace(/[\\/]+$/, "") === right.replace(/[\\/]+$/, "")
}

function permissionKind(command: string | undefined, targetPath: string | undefined, toolKind: string | undefined): string {
  if (toolKind === "edit" || toolKind === "write" || toolKind === "patch") return "File edit"
  if (command !== undefined) return "Command"
  if (targetPath !== undefined) return "File"
  return "Request"
}

function InlineExecution({ metadata, copy, required }: { metadata?: Record<string, unknown>; copy: NeedsYouCopy; required?: boolean }) {
  const { command, executionDirectory, targetPath, toolKind } = permissionExecutionContext(metadata)
  const tool = typeof metadata?.toolName === "string" && metadata.toolName.trim() ? metadata.toolName : toolKind
  if (!required && !tool && !command && !executionDirectory && !targetPath) return null
  return <dl className="lk-request-execution">
    <dt>{copy("Tool")}</dt><dd>{tool ? <code dir="ltr">{tool}</code> : copy("Not supplied by the harness")}</dd>
    <dt>{copy("Command")}</dt><dd>{command ? <pre dir="ltr" tabIndex={0}>{command}</pre> : copy("Not supplied by the harness")}</dd>
    <dt>{copy("Working directory")}</dt><dd>{executionDirectory ? <code dir="ltr">{executionDirectory}</code> : copy("Not supplied by the harness")}</dd>
    {targetPath ? <><dt>{copy("Target file")}</dt><dd><code dir="ltr">{targetPath}</code></dd></> : null}
  </dl>
}

/**
 * A native permission/question reply is acknowledged before OpenCode necessarily makes the resumed
 * turn's final transcript durable. Event delivery normally closes that gap, but OpenCode must not
 * depend on one `permission.replied`/`question.replied` edge surviving navigation, reconnect or
 * renderer scheduling. Reconcile immediately for every backend (the pre-existing behavior), then
 * exactly once more for OpenCode after the same bounded settle window used by the live Session
 * controller. This is user-action driven, not polling, and leaves ACP resolution semantics unchanged.
 */
export async function settleResolvedAttention(
  onResolved: () => Promise<void> | void,
  backend: ServerConfig["backend"],
  delayMs = ATTENTION_RESOLUTION_SETTLE_MS
): Promise<void> {
  await onResolved()
  if (backend !== "opencode") return
  await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, delayMs)))
  await onResolved()
}

export function WorkThreadAttention({ config, directory, questions, permissions, approvalIdentity, inline, onResolved }: Props) {
  const [answers, setAnswers] = useState<AnswerMap>({})
  const [custom, setCustom] = useState<CustomMap>({})
  const [submitting, setSubmitting] = useState<string | null>(null)
  const inFlight = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [machineIdentity, setMachineIdentity] = useState<{ name: string; id: string } | null>(null)
  const attention = classifyNativeSessionAttention({ questions, permissions })
  const authorizationRequired = attention.kind === "authorization"

  useEffect(() => {
    setAnswers({})
    setCustom({})
    setError(null)
  }, [questions.map((request) => request.id).join("|"), permissions.map((request) => request.id).join("|")])

  useEffect(() => {
    let active = true
    setMachineIdentity(null)
    if (permissions.length && !inline) {
      void discoverMachine(config, { allowCachedOnTransportFailure: true })
        .then((snapshot) => {
          if (active && snapshot) setMachineIdentity({ name: snapshot.machine.name, id: snapshot.machine.id })
        })
        .catch(() => undefined)
    }
    return () => { active = false }
  }, [config.host, config.port, config.backend, config.agentId, permissions.length, Boolean(inline)])

  if (questions.length === 0 && permissions.length === 0) return null
  const elevationConnection = inline?.approvalsConnection ?? isLkApprovalsConnection(config)
  const copy = inline?.copy
  const t: NeedsYouCopy = copy ?? ((text) => text)
  const legacyDetailsRequired = (question: QuestionRequest["questions"][number]) =>
    Boolean(inline && elevationConnection && question.detailsUrl && !question.details)

  async function persistSuccessfulPermissionDecision(request: PermissionRequest, reply: "once" | "always" | "reject") {
    let identity = approvalIdentity
    if (identity && request.sessionID !== identity.sessionID) return
    if (!identity) {
      // HR3 surfaces already discover this machine, so this is normally an in-memory cache hit. On a
      // legacy bridge there is no machine identity (and no metadata endpoint), which correctly means
      // "do not record" rather than manufacturing one from host:port.
      const machine = await discoverMachine(config)
      if (!machine) return
      identity = {
        machineID: machine.machine.id,
        agentID: config.agentId || config.backend,
        sessionID: request.sessionID,
        directory
      }
    }
    const explanation = permissionExplanation(request)
    await recordApprovalDecision(config, {
      ...identity,
      requestID: request.id,
      requestedAction: request.permission,
      boundary: request.patterns,
      decision: reply,
      decidedAt: new Date().toISOString(),
      ...(explanation ? { explanation } : {})
    })
  }

  async function decide(request: PermissionRequest | QuestionRequest, send: () => Promise<AttentionReply>, onAccepted?: () => void) {
    if (inFlight.current || inline?.disabled) return
    inFlight.current = true
    setSubmitting(request.id)
    setError(null)
    try {
      let reply
      try {
        reply = await send()
      } catch (reason) {
        if (!(reason instanceof MachineHttpError) || (reason.status !== 409 && reason.status !== 410)) throw reason
        const resolution = matchingAttentionResolution(reason.body, request.id, request.digest)
        inline?.onOutcome(resolution ? { state: "answered", resolution } : { state: "closed" })
        setError(t("This request changed or closed before your reply."))
        await settleResolvedAttention(onResolved, config.backend)
        return
      }
      const resolution = matchingAttentionResolution(reply, request.id, request.digest)
      const accepted = reply === true || (typeof reply === "object" && reply?.ok === true && resolution?.answeredBy !== "cto")
      if (accepted) {
        inline?.onOutcome(request.id.startsWith("collab-") ? { state: "sent" } : { state: "answered", local: true, resolution })
        onAccepted?.()
      } else {
        inline?.onOutcome(resolution ? { state: "answered", resolution } : { state: "closed" })
        setError(t("This request changed or closed before your reply."))
      }
      await settleResolvedAttention(onResolved, config.backend)
    } catch (reason) {
      setError(inline ? t("Unable to confirm the reply. Check the connection and try again.") : reason instanceof Error ? reason.message : String(reason))
    } finally {
      inFlight.current = false
      setSubmitting(null)
    }
  }

  function respondPermission(request: PermissionRequest, reply: "once" | "always" | "reject") {
    return decide(request, () => api.replyPermission(config, request.id, reply, directory, request.digest),
      () => void persistSuccessfulPermissionDecision(request, reply).catch(() => undefined))
  }

  async function respondQuestion(request: QuestionRequest, formAnswers?: AcpQuestionAnswer[] | null) {
    let result: string[][] | AcpQuestionAnswer[] | null
    if (formAnswers === undefined) {
      if (request.questions.some((question, index) =>
        legacyDetailsRequired(question) && (answers[answerKey(request.id, index)]?.[0] !== "Deny" || custom[answerKey(request.id, index)]))) {
        setError(t("Exact details are unavailable. You can deny, but cannot approve from this card."))
        return
      }
      result = request.questions.map((_question, index) => {
        const key = answerKey(request.id, index)
        const selected = answers[key] ?? []
        const typed = (custom[key] || "").trim()
        return typed ? [...selected, typed] : selected
      })
      if (result.some((answer) => answer.length === 0)) {
        setError(t("Answer each question before continuing."))
        return
      }
    } else {
      result = formAnswers
    }
    await decide(request, () => result === null
      ? api.rejectQuestion(config, request.id, directory, request.digest)
      : api.replyQuestion(config, request.id, result, directory, request.digest))
  }

  function toggleOption(requestID: string, questionIndex: number, label: string, multiple: boolean) {
    const key = answerKey(requestID, questionIndex)
    setAnswers((current) => {
      const selected = current[key] ?? []
      if (!multiple) return { ...current, [key]: [label] }
      return {
        ...current,
        [key]: selected.includes(label) ? selected.filter((value) => value !== label) : [...selected, label]
      }
    })
  }

  return (
    <section
      className="tdw-attention bui-approval"
      aria-label={authorizationRequired ? "Authorization required" : "Agent needs your input"}
      aria-live="polite"
    >
      <div className="tdw-attention-heading">
        <span><i className="bui-approval-dot" aria-hidden="true" />{authorizationRequired ? "Authorization required" : "Needs your input"}</span>
        <strong>
          {authorizationRequired
            ? "The coding agent is blocked until you allow or deny this request."
            : "The coding agent is waiting for your answer."}
        </strong>
      </div>

      {questions.map((request) => <div className="tdw-attention-request" key={request.id}>
      {copy ? <InlineExecution metadata={request.metadata} copy={copy} /> : null}
      {request.form ? (
        <AcpQuestionForm form={request.form} busy={submitting === request.id}
          disabled={inline?.disabled} copy={copy} allowSkip={!elevationConnection && request.metadata?.allowSkip !== false}
          onReply={(answers) => void respondQuestion(request, answers)} />
      ) : (
        <div className="tdw-attention-card">
          {request.questions.map((question, index) => {
            const key = answerKey(request.id, index)
            const selected = answers[key] ?? []
            const detailsUrl = question.detailsUrl
            const match = typeof detailsUrl === "string" && elevationConnection ? detailsUrl.match(ELEVATION_DETAILS) : null
            const elevationDetails = match && match[0] === detailsUrl && request.id === `acp-${match[1]}-${match[2]}`
            return (
              <fieldset key={key} disabled={inline?.disabled || submitting === request.id}>
                <legend dir="auto">{question.header || t("Question")}</legend>
                <p className={inline ? "lk-untrusted-prose" : undefined} dir="auto" style={elevationDetails ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : undefined}>
                  {question.question}
                </p>
                {elevationDetails ? (
                  <div>
                    {question.decisionDeclined === true ? <strong style={{ color: "var(--bui-danger, #c2413b)" }}>{t("CTO declined")}</strong> : null}
                    {!inline ? <>{" "}<a href={detailsUrl} target={Capacitor.getPlatform() === "android" ? undefined : "_blank"} rel="noopener noreferrer">Details</a></> : null}
                  </div>
                ) : null}
                {inline && elevationConnection && question.details ? <>
                  <strong>{t("Exact request details")}</strong>
                  <pre className="lk-untrusted-prose" dir="auto">{question.details}</pre>
                </> : null}
                {legacyDetailsRequired(question) ? <p role="status">{t("Exact details are unavailable. You can deny, but cannot approve from this card.")}</p> : null}
                {question.options?.length ? (
                  <div className="tdw-attention-options">
                    {question.options.map((option) => (
                      <button
                        type="button"
                        className={selected.includes(option.label) ? "selected" : ""}
                        aria-pressed={selected.includes(option.label)}
                        disabled={legacyDetailsRequired(question) && option.label !== "Deny"}
                        onClick={() => toggleOption(request.id, index, option.label, Boolean(question.multiple))}
                        key={option.label}
                      >
                        <strong dir="auto">
                          <i className="bui-approval-check" aria-hidden="true">{selected.includes(option.label) ? "✓" : ""}</i>
                          {option.label}
                        </strong>
                        {option.description ? <span dir="auto">{option.description}</span> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
                {question.custom !== false ? (
                  <input
                    value={custom[key] || ""}
                    onChange={(event) => setCustom((current) => ({ ...current, [key]: event.target.value }))}
                    placeholder={t("Type another answer...")}
                    aria-label={question.header || question.question || t("Question")}
                    dir="auto"
                  />
                ) : null}
              </fieldset>
            )
          })}
          <div className="tdw-attention-actions">
            {/* The approvals bridge handles a generic ACP skip as an explicit Deny. */}
            {!elevationConnection && request.id.startsWith("acp-") && request.metadata?.allowSkip !== false ?
              <button type="button" className="tdw-button secondary" disabled={inline?.disabled || submitting === request.id}
                onClick={() => void respondQuestion(request, null)}>{t("Skip")}</button> : null}
            <button type="button" className="tdw-button primary" disabled={inline?.disabled || submitting === request.id} onClick={() => void respondQuestion(request)}>
              {t(submitting === request.id ? "Sending…" : "Send answer")}
            </button>
          </div>
        </div>
      )}</div>)}

      {permissions.map((request) => {
        const execution = permissionExecutionContext(request.metadata)
        const offeredReplies = Array.isArray(request.metadata?.availableReplies)
          ? request.metadata.availableReplies.filter((value): value is string => typeof value === "string")
          : null
        const title = request.permission?.trim() || "Permission requested"
        const command = execution.command
        const targetPath = execution.targetPath
        const redundantTitle = (command !== undefined && title === command.trim())
          || (targetPath !== undefined && (title === targetPath || title === baseName(targetPath)))
        const explanation = permissionExplanation(request)
        const machineName = machineIdentity?.name || "Machine name unavailable"
        const machineID = machineIdentity?.id || approvalIdentity?.machineID
        const kind = permissionKind(command, targetPath, execution.toolKind)
        const disabled = inline?.disabled || submitting === request.id
        const actions = <div className="tdw-attention-actions">
          {(!offeredReplies || offeredReplies.includes("reject")) ? <button type="button" className="tdw-button secondary bui-approval-deny" disabled={disabled} onClick={() => void respondPermission(request, "reject")}>{t("Deny")}</button> : null}
          {(!offeredReplies || offeredReplies.includes("once")) ? <button type="button" className="tdw-button secondary" disabled={disabled} onClick={() => void respondPermission(request, "once")}>{t("Allow once")}</button> : null}
          {(offeredReplies ? offeredReplies.includes("always") : !inline) ? <button type="button" className="tdw-button primary" disabled={disabled} onClick={() => void respondPermission(request, "always")}>{t("Always allow")}</button> : null}
        </div>
        if (copy) return <div className="tdw-attention-card bui-approval-card" key={request.id}>
          <InlineExecution metadata={request.metadata} copy={copy} required />
          {!redundantTitle && title !== explanation ? <p className="lk-untrusted-prose" dir="auto">{title}</p> : null}
          {explanation ? <p className="lk-untrusted-prose" dir="auto">{explanation}</p> : null}
          {request.patterns?.length ? <div className="bui-approval-scopes" aria-label={t("Requested scope")}>
            {request.patterns.map((pattern, index) => <code dir="ltr" key={index}>{pattern}</code>)}
          </div> : null}
          {actions}
        </div>
        return (
        <div className="tdw-attention-card bui-approval-card" key={request.id}>
          <div className="bui-approval-top">
            <span className="bui-approval-kind">{kind}</span>
            <span className="bui-approval-machine">{machineName} · {harnessName(config)}</span>
          </div>
          {redundantTitle ? null : <p className="bui-approval-title">{title}</p>}
          {command !== undefined ? (
            <pre className="bui-approval-command" tabIndex={0} title={command}>{command}</pre>
          ) : null}
          {targetPath !== undefined ? (
            <p className="bui-approval-target">
              <span>Target file</span>
              <code title={targetPath}>{targetPath}</code>
            </p>
          ) : null}
          {command === undefined && targetPath === undefined
            ? <p className="bui-approval-missing">{kind === "File edit" ? "Target file not supplied by the harness." : "Exact command not supplied by the harness."}</p>
            : null}
          <div className="bui-approval-paths">
            {directory
              ? <span title={directory}>Session <code>{directory}</code></span>
              : <span>Session directory unavailable</span>}
            {execution.executionDirectory !== undefined && !samePath(execution.executionDirectory, directory)
              ? <span title={execution.executionDirectory}>Runs in <code>{execution.executionDirectory}</code></span>
              : null}
          </div>
          {actions}
          <details className="bui-approval-details">
            <summary>More details</summary>
            <dl>
              <dt>Machine</dt><dd>{machineName}</dd>
              {machineID ? <><dt>Machine ID</dt><dd><code>{machineID}</code></dd></> : null}
              <dt>Harness</dt><dd>{harnessName(config)}</dd>
              <dt>Gateway</dt><dd><code>{config.host}:{config.port}</code></dd>
              <dt>Session directory</dt><dd>{directory ? <code>{directory}</code> : "Not available"}</dd>
              <dt>Execution directory</dt><dd>{execution.executionDirectory !== undefined ? <code>{execution.executionDirectory}</code> : "Not supplied by the harness"}</dd>
              {execution.toolKind !== undefined || request.metadata?.toolName !== undefined ? (
                <><dt>Tool</dt><dd>{typeof request.metadata?.toolName === "string" ? request.metadata.toolName : execution.toolKind}</dd></>
              ) : null}
              {explanation ? <><dt>Reason</dt><dd>{explanation}</dd></> : null}
            </dl>
            {request.patterns?.length ? (
              <div className="bui-approval-scopes" aria-label="Requested scope">
                {request.patterns.map((pattern) => <code key={pattern}>{pattern}</code>)}
              </div>
            ) : null}
            <p>If you do nothing, this request remains blocked.</p>
          </details>
        </div>
        )
      })}

      {error ? <div className="tdw-inline-error" role="alert">{error}</div> : null}
    </section>
  )
}

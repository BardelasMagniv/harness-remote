import type { MessageEnvelope, MessagePart } from '../types'

export type StandupState = 'working' | 'blocked' | 'done' | 'idle'
export type StandupUpdate = {
  state: StandupState
  caption: string
  done: string
  doing: string
  blocked: string
  steps: { at?: number; label: string }[]
  helpers: number
  doneToday: boolean
  available: boolean
  token?: string
}

const phrases = {
  ask: ['Preparing a question', 'Asked for input'],
  task: ['Calling in a helper', 'Called in a helper'],
  read: ['Reading project material', 'Read project material'],
  edit: ['Making a change', 'Made a change'],
  search: ['Searching project material', 'Searched project material'],
  check: ['Running a check', 'Ran a check'],
  repo: ['Checking code and review status', 'Checked code and review status'],
  run: ['Running a command', 'Ran a command'],
  fetch: ['Looking up information', 'Looked up information'],
} as const

type StepKind = keyof typeof phrases

function classify(part: MessagePart): { kind?: StepKind; children?: number } {
  const { tool = '', kind, state } = part
  const args = state?.input as { tasks?: unknown; command?: unknown } | undefined
  const command = typeof args?.command === 'string' ? args.command : ''
  const children = Array.isArray(args?.tasks) ? args.tasks.filter((task) => task && typeof task.task === 'string' && task.task.trim()).length : 0
  if (children || (!command && /^(?:(?:functions|omp)[._])?(?:task|delegate|subagent)$/i.test(tool))) return { kind: 'task', children: children || 1 }
  if (/^(?:(?:functions|omp)[._])?(?:ask|question|permission)$/i.test(tool)) return { kind: 'ask' }
  if (command) {
    if (/\b(?:gh\s+(?:pr|run|api)|git\s+(?:status|log|diff|show|rev-parse))\b/i.test(command)) return { kind: 'repo' }
    if (/\b(?:vitest|pytest|unittest|test|lint|typecheck)\b/i.test(`${state?.title ?? ''} ${command}`)) return { kind: 'check' }
    if (/\b(?:rg|grep|find)\s/i.test(command)) return { kind: 'search' }
    if (/\b(?:jq|cat|sed|tail|head)\s/i.test(command)) return { kind: 'read' }
    return { kind: 'run' }
  }
  if (kind === 'search' || /\b(?:grep|glob|search|recall)\b/i.test(tool)) return { kind: 'search' }
  if (kind === 'read' || /\b(?:read|view|inspect)\b/i.test(tool)) return { kind: 'read' }
  if (kind === 'edit' || /\b(?:patch|edit|write|replace)\b/i.test(tool)) return { kind: 'edit' }
  if (kind === 'execute' || /\b(?:bash|shell|exec|terminal)\b/i.test(tool)) return { kind: 'run' }
  if (kind === 'fetch' || /^mcp__/i.test(tool)) return { kind: 'fetch' }
  return {}
}

export function summarizeStandup(messages: readonly MessageEnvelope[] | undefined, chat: { working?: boolean; attention?: boolean; failed?: boolean }, { today, until }: { today: number; until: number }): StandupUpdate {
  const steps: StandupUpdate['steps'] = []
  let latest: string | undefined, complete: string | undefined, token: string | undefined
  let helpers = 0, lastReply = 0, lastReplyAction: string | undefined, doneToday = false, failed = Boolean(chat.failed)
  const tail = messages ?? []
  function recordReply(at: number) {
    if (at > until) return
    lastReply = at; lastReplyAction = complete; doneToday ||= at >= today
    steps.push({ at, label: 'Posted a reply' })
  }
  for (let i = 0; i < tail.length; i++) {
    const { info, parts } = tail[i]
    if (info.role === 'user' && !info.queued) {
      token = info.id; latest = undefined; complete = undefined; helpers = 0; failed = Boolean(chat.failed)
      steps.push({ at: info.time.created, label: 'Received a request' })
      continue
    }
    if (info.role !== 'assistant') continue
    let at = info.time.created
    let hasText = false, closesWithText = false
    for (const part of parts) {
      if (part.type === 'text') {
        closesWithText = Boolean(part.text?.trim())
        hasText ||= closesWithText
        continue
      }
      if (part.type !== 'tool') continue
      closesWithText = false
      const start = part.state?.time?.start, end = part.state?.time?.end
      const eventTime = end ?? start ?? info.time.created
      at = Math.max(at, eventTime)
      const { kind, children = 0 } = classify(part)
      const phase = part.state?.status
      if (phase === 'error') { steps.push({ at: eventTime, label: 'A step did not finish' }); continue }
      if (!kind || phase === 'incomplete') continue
      const finished = phase === 'completed' || Boolean(end)
      const label = phrases[kind][finished ? 1 : 0]
      latest = finished ? `Last step: ${label[0].toLowerCase()}${label.slice(1)}.` : `${label}.`
      if (finished) complete = label
      if (finished || phase === 'running') helpers += children
      steps.push({ at: eventTime, label })
    }
    if (info.error || info.interrupted) {
      failed = true
      steps.push({ at: info.time.completed ?? at, label: 'Turn ended without a reply' })
      continue
    }
    const next = tail[i + 1]?.info
    // Native ACP histories can omit completion timestamps. A later delivered request or an
    // idle tail ending in text is evidence of a reply; live text in an open turn is not.
    if (hasText && info.time.completed) recordReply(info.time.completed)
    else if (closesWithText && ((next?.role === 'user' && !next.queued) || (!next && !failed && !chat.working && !chat.attention))) recordReply(at)
  }
  const state = chat.attention ? 'blocked' : chat.working ? 'working' : lastReply && !failed ? 'done' : 'idle'
  const done = lastReply ? lastReplyAction ? `${lastReplyAction} and replied.` : 'Posted a reply.' : messages ? 'No completed reply recorded.' : 'Recent activity is unavailable.'
  const doing = chat.working && !chat.attention ? latest ?? 'Working on a request.' : chat.attention ? 'Paused for your input.' : 'No turn is running.'
  const blocked = chat.attention ? 'Waiting for your answer or permission.' : failed ? 'The last turn ended without a reply.' : 'No blocker reported.'
  const caption = chat.attention || (failed && !chat.working) ? blocked : chat.working ? doing : lastReply ? done : 'No turn running.'
  const recent: StandupUpdate['steps'] = []
  steps.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  for (const step of steps) {
    if (recent[recent.length - 1]?.label !== step.label) recent.push(step)
    if (recent.length === 4) break
  }
  return { state, caption, done, doing, blocked, steps: recent, helpers, doneToday, available: Boolean(messages), token }
}

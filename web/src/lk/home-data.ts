import type { NativeSessionSurfaceTarget } from '../native-session-discovery'
import type { MessageEnvelope, ServerConfig } from '../types'
import type { AttentionOutcome, AttentionRequest } from '../attention-decision'
import type { LkLane, LkMachine } from './machines'

export const HOME_REFRESH_MS = 10_000

export type HomeMachine = { key: string; name: LkMachine; lane: LkLane; config: ServerConfig; state: 'loading' | 'online' | 'offline' }
export type HomeAttentionSource = "agent" | "terminal" | "approval" | "approvals"
export type HomeAttention = { key: string; source: HomeAttentionSource; kind: AttentionRequest["kind"] } & (
  | { outcome: AttentionOutcome; inline?: never }
  | { outcome?: never; inline: AttentionRequest & {
      config: ServerConfig; directory?: string; machineID: string
      refresh: () => Promise<void>; record: (outcome: AttentionOutcome) => void
    } }
)
export type HomeRequest = HomeAttention & { chatKey?: string; sessionTitle: string; subtitle: string; tag?: string; open: () => void; disabled?: boolean }
export type HomeOutcome = 'finished' | 'stopped' | 'error'
export type HomeChat = {
  key: string; connectionKey: string; title: string; subtitle: string; tag?: string; updatedAt: number; open: () => void; disabled?: boolean
  target?: NativeSessionSurfaceTarget; working?: boolean; failed?: boolean; attention?: boolean
}
export type HomeActivity = { step?: string; startedAt?: number; operationToken?: string; outcome?: HomeOutcome }
export type HomeStats = { cpuPct: number; memUsedGb: number; memTotalGb: number; diskFreeGb: number | null }
export type HomeUsage = { available: boolean; providers?: {
  anthropic?: { fiveHour?: number; weekly?: number }; codex?: { fiveHour?: number; weekly?: number }
  grok?: { weekly?: number; botWeekly?: number }; cursor?: { monthly?: number; otherMonthly?: number }
} }

function summary(text: string | undefined): string | undefined {
  return text?.trim().split('\n', 1)[0].replace(/^#+\s*|^\*\*|\*\*$/g, '').trim().slice(0, 135) || undefined
}

/** Only the last delivered prompt and its own replies can describe the current/last turn. */
export function homeActivity(messages: readonly MessageEnvelope[], working: boolean): HomeActivity {
  let from = messages.length - 1
  while (from >= 0 && (messages[from].info.role !== 'user' || messages[from].info.queued)) from--
  const prompt = messages[from]?.info
  let step: string | undefined, stopped = false, failed = false, answered = false
  for (let i = from + 1; i < messages.length; i++) {
    const message = messages[i]
    if (message.info.role !== 'assistant') continue
    const error = message.info.error
    const reason = `${error?.name ?? ''} ${error?.message ?? ''} ${error?.data?.message ?? ''}`
    const interrupted = message.info.interrupted === true || /\b(?:aborted|cancelled|canceled|interrupted by user)\b/i.test(reason)
    stopped ||= interrupted
    failed ||= Boolean(error && !interrupted)
    for (const part of message.parts) {
      if (part.type === 'tool') step = summary(part.state?.title || part.tool) || step
      else if (part.type === 'reasoning') step = summary(part.text) || step
      else if (part.type === 'text' && part.text?.trim()) answered = true
    }
  }
  const outcome = working ? undefined : failed ? 'error' : stopped ? 'stopped' : answered ? 'finished' : undefined
  return { step, startedAt: prompt?.time.created, operationToken: prompt?.id, outcome }
}

export function recentHomeChats(chats: readonly HomeChat[], limit = 8): HomeChat[] {
  return chats.filter((chat) => chat.updatedAt > 0).sort((a,b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key)).slice(0,limit)
}

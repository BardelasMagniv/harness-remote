import { api } from '../api'
import type { HomeChat, HomeMachine } from './home-data'
import { summarizeStandup, type StandupUpdate } from './standup-data'

const TAIL_SIZE = 24
const IDLE_PER_DAEMON = 12
export type StandupEvidence = {
  seats: { chat: HomeChat; update: StandupUpdate; model?: string }[]
  limited: boolean
  connected: number
  total: number
}

export async function collectStandupEvidence({ machines, chats, since, until, signal, previous }: {
  machines: readonly HomeMachine[]; chats: readonly HomeChat[]; since: number; until: number; signal: AbortSignal
  previous?: StandupEvidence
}): Promise<StandupEvidence> {
  const online = new Set(machines.filter(({ state }) => state === 'online').map(({ key }) => key))
  const counts = new Map<string, number>()
  const cached = new Map(previous?.seats.map((seat) => [seat.chat.key, seat] as const))
  const midnight = new Date(until); midnight.setHours(0, 0, 0, 0)
  const window = { today: midnight.getTime(), until }
  let limited = false
  const selected = [...chats].sort((a, b) => Number(Boolean(b.attention)) - Number(Boolean(a.attention))
    || Number(Boolean(b.working)) - Number(Boolean(a.working)) || b.updatedAt - a.updatedAt)
    .filter(({ connectionKey, target, disabled, updatedAt, working, attention }) => {
      if (!target || disabled || !online.has(connectionKey)) return false
      if (working || attention) return true
      if (updatedAt <= since || updatedAt > until) return false
      const count = counts.get(connectionKey) ?? 0
      if (count >= IDLE_PER_DAEMON) { limited = true; return false }
      counts.set(connectionKey, count + 1)
      return true
    })
  const seats = new Array<StandupEvidence['seats'][number]>(selected.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, selected.length) }, async () => {
    while (!signal.aborted && next < selected.length) {
      const index = next++
      const chat = selected[index]
      const target = chat.target!
      const prior = cached.get(chat.key)
      if (prior?.update.available && !chat.working && !chat.attention && !prior.chat.working && !prior.chat.attention
        && chat.updatedAt === prior.chat.updatedAt && chat.failed === prior.chat.failed && chat.connectionKey === prior.chat.connectionKey) {
        seats[index] = { ...prior, chat }
        continue
      }
      const tail = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, TAIL_SIZE, true, true).catch(() => null)
      const model = tail?.model?.modelID
      seats[index] = { chat, update: summarizeStandup(tail?.messages, chat, window), model }
    }
  }))
  return { seats, limited, connected: online.size, total: machines.length }
}

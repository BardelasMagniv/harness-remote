import { api, type MessagePage } from '../api'
import type { HomeChat, HomeMachine } from './home-data'
import { summarizeStandup, type StandupUpdate } from './standup-data'

const TAIL_SIZE = 24
const IDLE_PER_DAEMON = 12
export type StandupEvidence = {
  seats: { chat: HomeChat; update: StandupUpdate; model?: string }[]
  limited: boolean
  connected: number
  total: number
  pending: number
}

export async function collectStandupEvidence({ machines, chats, since, until, signal, previous, publish, inFlight }: {
  machines: readonly HomeMachine[]; chats: readonly HomeChat[]; since: number; until: number; signal: AbortSignal
  previous?: StandupEvidence
  publish: (evidence: StandupEvidence) => void
  inFlight: Map<string, Promise<MessagePage>>
}): Promise<void> {
  const online = new Set(machines.filter(({ state }) => state === 'online').map(({ key }) => key))
  const counts = new Map<string, number>()
  const cached = new Map(previous?.seats.map((seat) => [seat.chat.key, seat] as const))
  const midnight = new Date(until); midnight.setHours(0, 0, 0, 0)
  const window = { today: midnight.getTime(), since, until }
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
  const seats: StandupEvidence['seats'] = []
  const reads: number[] = []
  for (const chat of selected) {
    const prior = cached.get(chat.key)
    const same = prior?.update.available && chat.updatedAt === prior.chat.updatedAt && chat.connectionKey === prior.chat.connectionKey
      && chat.failed === prior.chat.failed && chat.working === prior.chat.working && chat.attention === prior.chat.attention
    if (!same || chat.working || chat.attention) reads.push(seats.length)
    seats.push(same ? { ...prior, chat } : { chat, update: summarizeStandup(undefined, chat, window), model: prior?.model })
  }
  let pending = reads.length
  const report = () => {
    if (!signal.aborted) publish({ seats: seats.slice(), pending, limited, connected: online.size, total: machines.length })
  }
  report()
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, reads.length) }, async () => {
    while (!signal.aborted && next < reads.length) {
      const index = reads[next++]
      const chat = selected[index]
      const target = chat.target!
      const key = JSON.stringify([chat.connectionKey, target.agentID, target.sessionID, target.directory])
      let reading = inFlight.get(key)
      if (!reading) {
        reading = api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, TAIL_SIZE, true, true)
        inFlight.set(key, reading)
        void reading.finally(() => inFlight.delete(key)).catch(() => undefined)
      }
      const tail = await reading.catch(() => null)
      const model = tail?.model?.modelID ?? seats[index].model
      seats[index] = { chat, update: summarizeStandup(Array.isArray(tail?.messages) ? tail.messages : undefined, chat, window), model }
      pending--
      report()
    }
  }))
}

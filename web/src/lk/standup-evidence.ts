import { api } from "../api"
import { standupTurn, type HomeChat, type HomeMachine, type StandupTurn } from "./home-data"

const TAIL_SIZE = 24
const SESSIONS_PER_DAEMON = 12
export type StandupEvidence = { turns: { chat: HomeChat; turn: StandupTurn }[]; limited: boolean; connected: number; total: number }

export async function collectStandupEvidence({ machines, chats, since, until, signal }: {
  machines: readonly HomeMachine[]; chats: readonly HomeChat[]; since: number; until: number; signal: AbortSignal
}): Promise<StandupEvidence> {
  const online = new Set(machines.filter(({ state }) => state === "online").map(({ key }) => key))
  const counts = new Map<string, number>()
  let limited = false
  const selected = [...chats].sort((a, b) => Number(Boolean(b.attention)) - Number(Boolean(a.attention))
      || Number(Boolean(b.working)) - Number(Boolean(a.working)) || b.updatedAt - a.updatedAt)
    .filter(({ connectionKey, target, disabled, updatedAt, working, attention }) => {
      if (!target || disabled || !online.has(connectionKey) || (!working && !attention && (updatedAt <= since || updatedAt > until))) return false
      const count = counts.get(connectionKey) ?? 0
      if (count >= SESSIONS_PER_DAEMON) { limited = true; return false }
      counts.set(connectionKey, count + 1)
      return true
    })
  const turns = new Array<{ chat: HomeChat; turn: StandupTurn }>(selected.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(3, selected.length) }, async () => {
    while (!signal.aborted && next < selected.length) {
      const index = next++
      const chat = selected[index]
      const target = chat.target!
      const tail = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, TAIL_SIZE, true, true).catch(() => null)
      turns[index] = { chat, turn: standupTurn(tail?.messages, chat, since, until) }
    }
  }))
  return { turns, limited, connected: online.size, total: machines.length }
}

import { useEffect, useRef, useState } from "react"
import { api } from "../api"
import { MachineHttpError } from "../machine-request-error"
import type { ModelSelection, ServerConfig } from "../types"

export type ScheduledTarget = { config: ServerConfig; agentID: string; sessionID: string; directory: string }
export type ScheduledPrompt = {
  id: string
  agentId: string
  sessionId: string
  at: number
  text: string
  delivery: "queue" | "steer"
  status: "scheduled" | "sending" | "failed" | "uncertain" | "sent" | "cancelled"
}

function sameTarget(row: ScheduledPrompt, target: ScheduledTarget) {
  return typeof row.id === "string" && Number.isSafeInteger(row.at) && row.agentId === target.agentID && row.sessionId === target.sessionID
}

function terminal(row: ScheduledPrompt) { return row.status === "sent" || row.status === "cancelled" }

type ScheduleState = { key: string; delivery?: "queue" | "steer"; rows: ScheduledPrompt[] }
const empty: ScheduleState = { key: "", rows: [] }

export function useScheduledPrompts(target: ScheduledTarget | undefined) {
  const key = target ? JSON.stringify([target.config.host, target.config.port, target.config.username, target.agentID, target.sessionID]) : ""
  const targetRef = useRef(target)
  targetRef.current = target
  const scheduleKey = useRef(key)
  scheduleKey.current = key
  const mutation = useRef(0)
  const [state, setState] = useState(empty)
  const current = state.key === key ? state : empty

  useEffect(() => {
    const active = targetRef.current
    if (!active) return
    let alive = true
    let pending = false
    let timer = 0
    let routeMissing = false
    let discovered = false
    const refresh = async () => {
      if (!alive || pending || routeMissing) return
      if (document.hidden) { timer = window.setTimeout(refresh, 15_000); return }
      pending = true
      const generation = mutation.current
      let delay = 15_000
      try {
        if (!discovered) {
          discovered = (await api.discoverScheduledPrompts(active))?.supported === true
          if (!discovered) { routeMissing = true; return }
        }
        const data = await api.listScheduledPrompts(active)
        if (!alive || scheduleKey.current !== key || generation !== mutation.current) return
        const rows = Array.isArray(data?.schedules) ? data.schedules.filter((row) => sameTarget(row, active) && !terminal(row)) : []
        const delivery = data?.supported === true && (data.delivery === "queue" || data.delivery === "steer") ? data.delivery : undefined
        setState({ key, delivery, rows })
        if (rows.length) delay = 5_000
      } catch (reason) {
        if (reason instanceof MachineHttpError && reason.status !== undefined && [401, 403, 404, 405].includes(reason.status)) routeMissing = true
      } finally {
        pending = false
        if (alive && !routeMissing) timer = window.setTimeout(refresh, delay)
      }
    }
    const visible = () => { if (!document.hidden && !pending) { window.clearTimeout(timer); void refresh() } }
    void refresh()
    document.addEventListener("visibilitychange", visible)
    return () => { alive = false; window.clearTimeout(timer); document.removeEventListener("visibilitychange", visible) }
  }, [key])

  async function apply(write: (active: ScheduledTarget) => Promise<{ schedule: ScheduledPrompt }>) {
    if (!target) throw new Error("This chat is not connected to a timed-steer server.")
    mutation.current++
    let row: ScheduledPrompt
    try { row = (await write(target)).schedule }
    finally { mutation.current++ }
    if (!row || !sameTarget(row, target)) throw new Error("The server did not confirm the scheduled prompt for this chat.")
    if (scheduleKey.current === key) setState((prior) => {
      const rows = prior.key === key ? prior.rows.filter((item) => item.id !== row.id) : []
      if (!terminal(row)) rows.push(row)
      rows.sort((a, b) => a.at - b.at)
      return { key, delivery: prior.delivery, rows }
    })
  }

  return {
    ...current,
    create: (input: { clientRequestId: string; text: string; at: number; delivery: "queue" | "steer"; model?: ModelSelection | null }) => apply((active) => api.createScheduledPrompt(active, input)),
    change: (id: string, action: "edit" | "cancel" | "send", change?: { text: string; at?: number }) => apply((active) => api.changeScheduledPrompt(active, id, action, change))
  }
}

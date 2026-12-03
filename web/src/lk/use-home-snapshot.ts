import { useEffect, useRef, useState } from "react"
import { api } from "../api"
import { HOME_REFRESH_MS, homeActivity, type HomeActivity, type HomeChat, type HomeMachine, type HomeStats, type HomeUsage } from "./home-data"
import { LK_MACHINES, type LkMachine } from "./machines"

type Snapshot = {
  stats: Partial<Record<LkMachine, HomeStats | null>>
  activity: Record<string, HomeActivity | null>
  usage: HomeUsage | null | undefined
}

/** Dashboard reads do not take the writer. Limit parallel transcript reads on busy machines. */
export function useHomeSnapshot(machines: HomeMachine[], chats: HomeChat[]) {
  const latest = useRef({ machines, chats })
  latest.current = { machines, chats }
  const key = JSON.stringify([machines.map(({key, state}) => [key, state]), chats.map(({key, connectionKey, working}) => [key, connectionKey, working])])
  const [snapshot, setSnapshot] = useState<Snapshot>({ stats: {}, activity: {}, usage: undefined })
  useEffect(() => {
    let active = true, healthBusy = false, activityBusy = false
    const loadHealth = async () => {
      if (healthBusy) return
      healthBusy = true
      const online = latest.current.machines.filter(({ state }) => state === "online")
        .sort((a, b) => Number(b.lane === "main") - Number(a.lane === "main"))
      const stats = Promise.all(LK_MACHINES.map(async (name) => {
        for (const { config } of online.filter((connection) => connection.name === name)) {
          if (!active) break
          const result = await api.loadHomeStats(config).catch(() => null)
          if (result) return [name, result] as const
        }
        return [name, null] as const
      })).then((results) => {
        if (active) setSnapshot((previous) => ({ ...previous, stats: Object.fromEntries(results) }))
      })
      // Prefer the Server's configured subscriptions and pools, then fill missing providers from
      // the PC. Never sum the same subscription across machines or use an alternate lane.
      const usage = (async () => {
        const ordered = online.filter(({ lane }) => lane === "main")
          .sort((a, b) => Number(b.name === "Server") - Number(a.name === "Server"))
        let providers: NonNullable<HomeUsage["providers"]> | undefined
        for (const { config } of ordered) {
          if (!active) return null
          const result = await api.loadHomeUsage(config).catch(() => null)
          if (result?.available && result.providers) providers = { ...result.providers, ...providers }
          if (providers?.anthropic && providers.codex && providers.grok && providers.cursor) break
        }
        return providers ? { available: true, providers } : null
      })()
      try {
        const limits = await usage
        if (active) setSnapshot((previous) => ({ ...previous, usage: limits }))
        await stats
      } finally { healthBusy = false }
    }
    const loadActivity = async () => {
      if (activityBusy) return
      activityBusy = true
      const readable = latest.current.chats.filter((chat) => chat.target && !chat.disabled)
      let index = 0
      const workers = Array.from({ length: Math.min(4, readable.length) }, async () => {
        while (active && index < readable.length) {
          const { key, working, target } = readable[index++]
          if (!target) continue
          const tail = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, 24, true, true).catch(() => null)
          const activity = tail && homeActivity(tail.messages, Boolean(working))
          if (active) setSnapshot((previous) => ({ ...previous, activity: { ...previous.activity, [key]: activity } }))
        }
      })
      try {
        await Promise.all(workers)
      } finally { activityBusy = false }
    }
    const load = () => {
      if (!active || document.hidden) return
      void loadHealth()
      void loadActivity()
    }
    setSnapshot((previous) => ({ ...previous, activity: {} }))
    load()
    const timer = window.setInterval(load, HOME_REFRESH_MS)
    document.addEventListener("visibilitychange", load)
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", load) }
  }, [key])
  return snapshot
}

import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { HOME_REFRESH_MS, homeActivity, type HomeActivity, type HomeChat, type HomeMachine, type HomeStats, type HomeUsage } from './home-data'
import { readCompanyLive, type CompanyLive } from './company-operations'

type Snapshot = {
  stats: Record<string, HomeStats | null>
  activity: Record<string, HomeActivity | null>
  usage: HomeUsage | null | undefined
  company: CompanyLive | null | undefined
}

/** Dashboard reads do not take the writer. Limit parallel transcript reads on busy machines. */
export function useHomeSnapshot(machines: HomeMachine[], chats: HomeChat[]) {
  const latest = useRef({ machines, chats })
  latest.current = { machines, chats }
  const key = JSON.stringify([machines.map(({key, state}) => [key, state]), chats.map(({key, working}) => [key, working])])
  const [snapshot, setSnapshot] = useState<Snapshot>({ stats: {}, activity: {}, usage: undefined, company: undefined })
  useEffect(() => {
    let active = true, healthBusy = false, activityBusy = false, companyBusy = false
    const loadHealth = async () => {
      if (healthBusy) return
      healthBusy = true
      const { machines } = latest.current
      const online = machines.filter((machine) => machine.state === 'online')
      const stats = Promise.all(online.map(async ({ key, config }) => [key, await api.loadHomeStats(config).catch(() => null)] as const))
      void stats.then((machineValues) => {
        if (active) setSnapshot((previous) => ({ ...previous, stats: Object.fromEntries(machineValues) }))
      })
      // The server OMP pools both subscription accounts. Fall back to another reachable daemon
      // only when it cannot report any limits, instead of adding the same quota twice.
      const usage = (async () => {
        const ordered = [...online].sort((a,b) => Number(b.name.toLowerCase() === 'server') - Number(a.name.toLowerCase() === 'server'))
        for (const { config } of ordered) {
          const result = await api.loadHomeUsage(config).catch(() => null)
          if (result?.available && result.providers) return result
        }
        return null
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
      const { chats } = latest.current
      const activity: Snapshot['activity'] = {}
      const readable = chats.filter((chat) => chat.target && !chat.disabled)
      let index = 0
      const workers = Array.from({ length: Math.min(4, readable.length) }, async () => {
        while (active && index < readable.length) {
          const { key, working, target } = readable[index++]
          if (!target) continue
          const tail = await api.loadMessagePage(target.config, target.sessionID, target.directory, undefined, 24, true, true).catch(() => null)
          activity[key] = tail && homeActivity(tail.messages, Boolean(working))
        }
      })
      try {
        await Promise.all(workers)
        if (active) setSnapshot((previous) => ({ ...previous, activity }))
      } finally { activityBusy = false }
    }
    const load = () => {
      if (!active || document.hidden) return
      void loadHealth()
      void loadActivity()
      if (companyBusy) return
      companyBusy = true
      void readCompanyLive(AbortSignal.timeout(8_000)).catch(() => null).then((company) => {
        if (active) setSnapshot((previous) => ({ ...previous, company }))
      }).finally(() => { companyBusy = false })
    }
    void load()
    const timer = window.setInterval(load, HOME_REFRESH_MS)
    document.addEventListener('visibilitychange', load)
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', load) }
  }, [key])
  return snapshot
}

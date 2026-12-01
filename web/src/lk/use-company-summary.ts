import { useEffect, useState } from "react"
import { HOME_REFRESH_MS } from "./home-data"
import { PAPERCLIP_ORIGIN, parseCompanySummary, type CompanySummary } from "./unified"

export function useCompanySummary(enabled: boolean, onHome = false) {
  const [summary, setSummary] = useState<CompanySummary | null>(null)
  const [state, setState] = useState<"loading" | "ready" | "offline">("loading")
  useEffect(() => {
    if (!enabled) return
    const lifetime = new AbortController()
    let busy = false
    async function load() {
      if (busy || lifetime.signal.aborted || document.hidden) return
      busy = true
      try {
        const response = await fetch(`${PAPERCLIP_ORIGIN}/lk/summary`, {
          credentials: "omit", cache: "no-store", signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8_000)])
        })
        if (!response.ok) throw new Error("Company summary unavailable")
        const next = parseCompanySummary(await response.json())
        if (!next) throw new Error("Unrecognized company summary")
        if (!lifetime.signal.aborted) { setSummary(next); setState("ready") }
      } catch {
        if (!lifetime.signal.aborted) setState("offline")
      } finally { busy = false }
    }
    void load()
    const timer = window.setInterval(load, onHome ? HOME_REFRESH_MS : 20_000)
    document.addEventListener("visibilitychange", load)
    return () => {
      lifetime.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", load)
    }
  }, [enabled, onHome])
  return { summary, state }
}

import { useEffect } from "react"
import { LK_OWNER_ALERT_TARGET } from "../../electron/ipc-contract"
import { desktopRequestResult, isDesktopShell, notifyDesktopAttention } from "../desktopBridge"
import { useNotificationPreferences } from "../notification-preferences"
import type { ServerConfig } from "../types"

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
const idPattern = new RegExp(`^(?:${UUID}|gateway-watchdog-[0-9a-f]{32})$`)
const devicePattern = new RegExp(`^desktop-${UUID}$`)
const KEY = "lk-chats.owner-alert-device"
const POLL_MS = 45_000

type Machine = { id: string; config: ServerConfig }
type Alert = { id: string; title: string; body: string }

function deviceID(): string | null {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved && devicePattern.test(saved)) return saved
    const id = `desktop-${crypto.randomUUID()}`
    localStorage.setItem(KEY, id)
    return id
  } catch {
    return null
  }
}

function isAlert(value: unknown): value is Alert {
  if (!value || typeof value !== "object") return false
  const { id, title, body } = value as Partial<Alert>
  return typeof id === "string" && idPattern.test(id)
    && typeof title === "string" && title.length > 0 && title.length <= 240
    && typeof body === "string" && body.length > 0 && body.length <= 960
}

export function useDesktopOwnerAlerts(lk: boolean, machines: readonly Machine[]): void {
  const preferences = useNotificationPreferences()
  const enabled = lk && preferences.enabled && preferences.ownerAlerts && isDesktopShell()
  useEffect(() => {
    if (!enabled) return
    const device = deviceID()
    if (!device) return
    let closed = false
    let busy = false
    const query = `?device=${device}`
    const poll = async ({ id, config }: Machine) => {
      const result = await desktopRequestResult(config, { path: `/v1/owner-alerts${query}`, readTimeout: 5000 })
      if (!result.ok || closed || !Array.isArray(result.response.data)) return
      for (const alert of result.response.data.slice(0, 12)) {
        if (closed) break
        if (!isAlert(alert)) continue
        const posted = await notifyDesktopAttention({
          title: alert.title.slice(0, 120).replace(/[\uD800-\uDBFF]$/, ""), body: alert.body, overlayDescription: "Owner alerts",
          target: { machineID: id, agentID: LK_OWNER_ALERT_TARGET, sessionID: alert.id }
        })
        if (!posted) break
        const receipt = await desktopRequestResult(config, { path: `/v1/owner-alerts/${alert.id}/ack${query}`, method: "POST", readTimeout: 5000 })
        if (!receipt.ok) break
      }
    }
    const refresh = async () => {
      if (busy) return
      busy = true
      try { await Promise.allSettled(machines.map(poll)) }
      finally { busy = false }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), POLL_MS)
    return () => { closed = true; window.clearInterval(timer) }
  }, [enabled, machines])
}

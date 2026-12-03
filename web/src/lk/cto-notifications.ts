import type { MachineSnapshot, ServerConfig } from "../types"
import { isLkApprovalsConnection, lkConnection } from "./machines"

type Connection = { config: Pick<ServerConfig, "host" | "port">; name: string }
export type CtoNotificationSource = "approvals" | "cto" | "ordinary"

export function ctoNotificationSource(connection: Connection, daemon: MachineSnapshot["machine"]): CtoNotificationSource {
  if (isLkApprovalsConnection(connection.config)) return "approvals"
  const { lane } = lkConnection(connection, daemon)
  return lane === "fleet" || lane === "ops" ? "cto" : "ordinary"
}

export function muteCtoNotification(
  notifyForCto: boolean, source: CtoNotificationSource, id: string,
  session?: { sessionTitle?: string; origin?: unknown; directory?: string }
): boolean {
  if (notifyForCto || source === "approvals") return false
  return source === "cto"
    || /^job-[a-z0-9]/i.test(id)
    || /(?:^|[\s·])cto\s*·/i.test(session?.sessionTitle ?? "")
    || /(?:^|[\s·])job-[a-f0-9]{8,}(?:$|[\s·])/i.test(session?.sessionTitle ?? "")
    || typeof session?.origin === "string" && /^(?:cto|fleet|ops)$/i.test(session.origin.trim())
    || /^\/home\/(?:fleet|opsbot)\/work\//.test(session?.directory ?? "")
}

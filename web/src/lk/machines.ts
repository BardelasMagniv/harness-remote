import type { MachineSnapshot, ServerConfig } from "../types"

export const LK_MACHINES = ["PC", "Server"] as const
export type LkMachine = typeof LK_MACHINES[number]
export type LkLane = "main" | "account2" | "fleet" | "ops" | "approvals" | "timed" | "retired"
type Connection = { config: Pick<ServerConfig, "host" | "port">; name: string }
type Daemon = MachineSnapshot["machine"]
type Topology = { machine: LkMachine; lane: LkLane }

const SERVER_HOSTS = ["100.113.127.95", "ax42", "ax42.tail833b45.ts.net"]
const SERVER_LANES: Record<string, LkLane> = {
  server: "main", "server-account2": "account2", fleet: "fleet", ops: "ops", approvals: "approvals", "server-timed": "timed", company: "retired",
}
const PORT_LANES = new Map<number, LkLane>([
  [4900, "main"], [5900, "main"], [4901, "account2"], [5901, "account2"],
  [4902, "retired"], [5902, "retired"], [4903, "fleet"], [5903, "fleet"], [4904, "ops"], [5904, "ops"],
  [5905, "approvals"], [4906, "timed"], [5906, "timed"],
])

function hostName(value: string): string {
  try { return new URL(value.includes("://") ? value : `http://${value}`).hostname.toLowerCase().replace(/\.$/, "") }
  catch { return "" }
}

export function isLkApprovalsConnection(config: Connection["config"]): boolean {
  return config.port === 5905 && SERVER_HOSTS.includes(hostName(config.host))
}

export function lkConnection(connection: Connection, daemon?: Daemon): Topology {
  const onServer = SERVER_HOSTS.includes(hostName(connection.config.host))
  let lane = onServer ? PORT_LANES.get(connection.config.port) : undefined
  if (!lane) {
    for (const value of [daemon?.id, daemon?.name, connection.name]) {
      const key = value?.trim().toLowerCase() ?? ""
      if (Object.prototype.hasOwnProperty.call(SERVER_LANES, key)) { lane = SERVER_LANES[key]; break }
    }
  }
  return { machine: onServer || lane ? "Server" : "PC", lane: lane ?? "main" }
}

export function lkLaneTag(lane: LkLane): "CTO" | "ops" | "Timed" | undefined {
  return lane === "fleet" ? "CTO" : lane === "ops" ? "ops" : lane === "timed" ? "Timed" : undefined
}

export function lkConnectionLabel({ machine, lane }: Topology): string {
  return lane === "account2" ? "Account 2" : lane === "timed" ? "Server · Timed" : lane === "approvals" ? "Approvals"
    : lkLaneTag(lane) ?? (machine === "Server" ? "Main" : "PC connection")
}

export function lkProviderLabel(backend: string, label: string, lane: LkLane): string {
  const provider = backend === "omp" ? "OMP" : backend === "claude" ? "Claude Code" : backend === "codex" ? "Codex" : label
  return lane === "account2" ? `${provider} · account 2` : provider
}

export function lkCanCreate({ lane }: Topology, backend: string): boolean {
  return lane === "main" ? backend === "omp" || backend === "claude" || backend === "codex"
    : lane === "timed" ? backend === "omp"
      : lane === "account2" && (backend === "claude" || backend === "codex")
}

// Keep the shipped shared OMP pin key so upgraded installs keep their pinned sessions.
export function lkSessionStore(machine: LkMachine, backend: string): string | undefined {
  return machine === "Server" ? backend === "omp" ? "ax42-omp:ax42" : "ax42" : undefined
}

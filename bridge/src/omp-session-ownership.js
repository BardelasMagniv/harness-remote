import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { findExecutable } from "./executable-discovery.js"

const exec = promisify(execFile)
const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/
const PROBE_BATCH_SIZE = 64
const PROBE_OPTIONS = { timeout: 3_000, maxBuffer: 512 * 1024, windowsHide: true }

export function ompSessionWriteError(access) {
  const error = new Error(access === "terminal"
    ? "Live in terminal — view only. Close the terminal session before continuing here."
    : "OMP session ownership could not be checked. This session is view only until ownership can be verified.")
  error.code = "session_view_only"
  return error
}

export function createOmpSessionOwnershipProbe(command, { run = exec } = {}) {
  async function read(args) {
    // Prefer the same executable as ACP. A bare command on Windows must resolve to a native
    // executable or the installed npm command shim, just as it does at daemon startup.
    const executable = command === "omp" ? findExecutable("omp") ?? command : command
    const shim = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(executable)
    const program = shim ? process.env.ComSpec ?? "cmd.exe" : executable
    const argv = shim ? ["/d", "/s", "/c", executable, ...args] : args
    const { stdout } = await run(program, argv, PROBE_OPTIONS)
    return JSON.parse(stdout)
  }

  return async function inspect(ids) {
    const result = new Map(ids.map((id) => [id, "unverified"]))
    const candidates = [...result.keys()].filter((id) => SESSION_ID.test(id))
    if (!candidates.length) return result
    // The lease covers every persisted OMP writer, including terminals with Collab disabled.
    // Collab fills the gap before an interactive host's first durable write.
    const collab = read(["collab", "list", "--json"]).then((value) => {
      if (value?.version !== 1 || !Array.isArray(value.hosts)) throw new Error("Invalid OMP host list")
      return new Set(value.hosts.filter((host) => host?.relayConnected === true).map((host) => host.sessionId))
    }).catch(() => undefined)
    for (let offset = 0; offset < candidates.length; offset += PROBE_BATCH_SIZE) {
      const batch = candidates.slice(offset, offset + PROBE_BATCH_SIZE)
      const lease = await read(["session", "lease", "--json", "--", ...batch]).then((value) => {
        if (!Array.isArray(value?.held) || !Array.isArray(value.unknown)) throw new Error("Invalid OMP lease result")
        return { held: new Set(value.held), unknown: new Set(value.unknown) }
      }).catch(() => undefined)
      const hosts = await collab
      for (const id of batch) {
        if (hosts?.has(id) || lease?.held.has(id)) result.set(id, "terminal")
        else if (hosts && lease && !lease.unknown.has(id)) result.set(id, "available")
      }
    }
    return result
  }
}

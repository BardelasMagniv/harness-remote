import { execFile } from "node:child_process"
import { statfs } from "node:fs/promises"
import { cpus, freemem, homedir, totalmem } from "node:os"
import { setTimeout as wait } from "node:timers/promises"
import { promisify } from "node:util"

/** @typedef {{ cpuPct: number, memUsedGb: number, memTotalGb: number, diskFreeGb: number | null }} MachineStats */
/** @typedef {{ fiveHour?: number, weekly?: number }} RemainingUsage */
/** @typedef {{ grok?: { weekly?: number, botWeekly?: number }, cursor?: { monthly?: number, otherMonthly?: number } }} SubscriptionUsage */
/** @typedef {{ available: false } | { available: true, providers: { anthropic?: RemainingUsage, codex?: RemainingUsage } & SubscriptionUsage }} MachineUsage */

const GIB = 1024 ** 3
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const TELEMETRY_TTL_MS = 10_000
const USAGE_ARGS = ["usage", "--json", "--redact", "--no-extensions"]
/** @type {import("node:child_process").ExecFileOptionsWithStringEncoding} */
const USAGE_OPTIONS = { encoding: "utf8", timeout: 8000, maxBuffer: 1024 ** 2, windowsHide: true }
const execFileAsync = promisify(execFile)

/** @template T @param {() => Promise<T>} refresh @param {() => number} now */
function cachedTelemetry(refresh, now) {
  /** @type {T | undefined} */
  let cached
  let expiresAt = 0
  /** @type {Promise<T> | undefined} */
  let inFlight
  return () => {
    if (cached !== undefined && now() < expiresAt) return Promise.resolve(cached)
    return inFlight ??= refresh().then((result) => {
      cached = result
      expiresAt = now() + TELEMETRY_TTL_MS
      return result
    }).finally(() => { inFlight = undefined })
  }
}

export function createMachineStatsReader({ read = readMachineStats, now = () => performance.now() } = {}) {
  return cachedTelemetry(read, now)
}

function cpuTimes(cores) {
  let idle = 0
  let total = 0
  for (const { times } of cores) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { idle, total }
}

/**
 * Size fields are in GiB.
 * @returns {Promise<MachineStats>}
 */
export async function readMachineStats({
  platform = process.platform,
  homeDirectory,
  cpus: readCpus = cpus,
  freemem: readFreeMemory = freemem,
  totalmem: readTotalMemory = totalmem,
  statfs: readFilesystem = statfs,
  wait: waitForSample = wait
} = {}) {
  const before = cpuTimes(readCpus())
  await waitForSample(100)
  const after = cpuTimes(readCpus())
  const totalDelta = after.total - before.total
  const idleDelta = after.idle - before.idle
  const cpuPct = totalDelta > 0 ? Math.round(Math.max(0, Math.min(1, 1 - idleDelta / totalDelta)) * 100) : 0
  const totalMemory = readTotalMemory()
  const usedMemory = totalMemory - readFreeMemory()

  let diskFreeGb = null
  try {
    // A real user path selects the correct drive on Windows; "/" does not identify that volume.
    const { bsize, bavail } = await readFilesystem(platform === "win32" ? (homeDirectory ?? homedir()) : "/")
    diskFreeGb = bsize * bavail / GIB
  } catch {
    // Keep reporting CPU and RAM when this filesystem cannot be queried.
  }
  return { cpuPct, memUsedGb: usedMemory / GIB, memTotalGb: totalMemory / GIB, diskFreeGb }
}

function remainingPercent(pools, durationMs, primaryMeter) {
  let unmeteredPercent
  for (const pool of pools) {
    if (pool?.durationMs !== durationMs) continue
    const { accounts, remainingAccounts, meter } = pool
    if (meter != null && meter !== primaryMeter) continue
    if (!Number.isInteger(accounts) || accounts <= 0
      || !Number.isFinite(remainingAccounts) || remainingAccounts < 0 || remainingAccounts > accounts) continue
    const percent = Math.round(100 * remainingAccounts / accounts)
    if (primaryMeter === undefined || meter === primaryMeter) return percent
    unmeteredPercent ??= percent
  }
  return unmeteredPercent
}

/** @returns {RemainingUsage | undefined} */
function usageWindows(pools, primaryMeter) {
  if (!Array.isArray(pools)) return undefined
  const fiveHour = remainingPercent(pools, FIVE_HOURS_MS, primaryMeter)
  const weekly = remainingPercent(pools, WEEK_MS, primaryMeter)
  if (fiveHour === undefined && weekly === undefined) return undefined
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(weekly === undefined ? {} : { weekly })
  }
}

function subscriptionMeters(reports, provider, credential, meters) {
  if (!Array.isArray(reports)) return undefined
  const matching = reports.filter((report) => report?.provider === provider &&
    (credential ? String(report.metadata?.credentialId) === credential : true))
  // If the owner has not selected a credential, use an unambiguous report only. The first
  // returned account is not necessarily the owner, and the average can hide an exhausted plan.
  if (matching.length !== 1 || !Array.isArray(matching[0].limits)) return undefined
  const result = {}
  for (const limit of matching[0].limits) {
    if (!Object.hasOwn(meters, limit?.id)) continue
    const amount = limit.amount
    const remaining = amount?.remainingFraction ??
      (Number.isFinite(amount?.usedFraction) ? 1 - amount.usedFraction : undefined)
    if (Number.isFinite(remaining)) result[meters[limit.id]] = Math.max(0, Math.min(100, remaining * 100))
  }
  return Object.keys(result).length ? result : undefined
}

/** @returns {MachineUsage} */
function normalizeUsage(payload, { grokCredential, cursorCredential }) {
  const anthropic = usageWindows(payload?.capacity?.anthropic)
  // Codex calls the shared subscription meter "chat"; reserve and model pools are separate.
  const codex = usageWindows(payload?.capacity?.["openai-codex"], "chat")
  const grok = subscriptionMeters(payload?.reports, "xai-oauth", grokCredential, {
    "xai-oauth:credits:1w": "weekly", "xai-oauth:product:grokbot:1w": "botWeekly"
  })
  const cursor = subscriptionMeters(payload?.reports, "cursor", cursorCredential, {
    "cursor:usd:individual-auto": "monthly", "cursor:usd:individual-api": "otherMonthly"
  })
  if (!anthropic && !codex && !grok && !cursor) return { available: false }
  return { available: true, providers: {
    ...(anthropic ? { anthropic } : {}), ...(codex ? { codex } : {}),
    ...(grok ? { grok } : {}), ...(cursor ? { cursor } : {})
  } }
}

/** @returns {() => Promise<MachineUsage>} */
export function createUsageReader({
  exec = execFileAsync,
  now = () => performance.now(),
  grokCredential = process.env.LK_GROK_USAGE_CREDENTIAL_ID,
  cursorCredential = process.env.LK_CURSOR_USAGE_CREDENTIAL_ID
} = {}) {
  return cachedTelemetry(async () => {
    try {
      const child = exec("omp", USAGE_ARGS, USAGE_OPTIONS)
      child.child?.stdin?.end()
      const { stdout } = await child
      return normalizeUsage(JSON.parse(stdout), { grokCredential, cursorCredential })
    } catch {
      // Neither CLI output nor the child-process error may cross the HTTP boundary.
      return { available: false }
    }
  }, now)
}

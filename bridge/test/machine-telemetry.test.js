import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import test from "node:test"
import { createAgentRoutingServer } from "../src/agent-router.js"

const stats = { cpuPct: 50, memUsedGb: 12, memTotalGb: 16, diskFreeGb: 48 }
const usage = { available: true, providers: { anthropic: { fiveHour: 70, weekly: 42 }, codex: { weekly: 56 } } }
const pooled = (durationMs, accounts, remainingAccounts, extra) => ({ durationMs, accounts, remainingAccounts, ...extra })
const fixture = {
  reports: [{ provider: "anthropic", metadata: { accountId: "private-id", token: "private-token" } }],
  capacity: {
    anthropic: [pooled(18_000_000, 1, 0.7), pooled(604_800_000, 2, 1.6, { meter: "model-specific" }), pooled(604_800_000, 2, 0.84)],
    "openai-codex": [
      pooled(604_800_000, 2, 0.24, { meter: "gpt-reserve" }),
      pooled(604_800_000, 2, 1.12, { meter: "chat", credentialId: "private-id" }),
      pooled(18_000_000, 1, 0.9, { meter: "spark" }),
      pooled(86_400_000, 1, 0.5)
    ],
    gemini: [pooled(18_000_000, 1, 0.9)]
  },
  accountsWithoutUsage: [{ accountId: "private-id" }],
  disabledCredentials: ["private-token"]
}

test("serves authenticated machine telemetry without routing through a harness", async (t) => {
  const origin = "https://dashboard.example"
  const bridgeServer = new EventEmitter()
  let childRequests = 0
  bridgeServer.on("request", (_request, response) => {
    childRequests += 1
    response.writeHead(404)
    response.end()
  })
  const reads = []
  const server = createAgentRoutingServer({
    daemon: { snapshot: () => ({ agents: [] }) },
    config: { username: "bridge", password: "test", corsOrigins: [origin] },
    primaryAgentID: "codex",
    bridgeServer,
    machineStats: async () => { reads.push("stats"); return stats },
    readUsage: async () => { reads.push("usage"); return usage }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const headers = { Authorization: `Basic ${Buffer.from("bridge:test").toString("base64")}`, Origin: origin, "X-Harness-Backend": "opencode" }

  for (const [route, expected] of [["/v1/machine/stats", stats], ["/v1/usage", usage]]) {
    const unauthorized = await fetch(`${base}${route}`)
    assert.equal(unauthorized.status, 401)
    assert.deepEqual(reads, [])

    const preflight = await fetch(`${base}${route}`, { method: "OPTIONS", headers: { Origin: origin } })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin)

    const wrongMethod = await fetch(`${base}${route}`, { method: "POST", headers })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.get("allow"), "GET, OPTIONS")

    const response = await fetch(`${base}${route}`, { headers })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.deepEqual(await response.json(), expected)
    reads.pop()
  }
  assert.equal(childRequests, 0)
})

test("samples CPU deltas and finds free space on the Windows home volume", async () => {
  const { readMachineStats } = await import("../src/machine-telemetry.js")
  const gib = 1024 ** 3
  const cpu = (user, idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } })
  const samples = [[cpu(15, 85), cpu(15, 85)], [cpu(90, 110), cpu(40, 160)]]
  const homeDirectory = "D:\\Home\\operator"
  const options = {
    platform: "win32",
    homeDirectory,
    cpus: () => samples.shift(),
    totalmem: () => 16 * gib,
    freemem: () => 4 * gib,
    wait: async () => {},
    statfs: async (target) => {
      assert.equal(target, homeDirectory)
      return { bsize: 4096, bavail: 48 * gib / 4096, bfree: 52 * gib / 4096 }
    }
  }
  assert.deepEqual(await readMachineStats(options), stats)
  assert.deepEqual(await readMachineStats({
    ...options,
    cpus: () => [cpu(0, 100)],
    statfs: async () => { throw new Error("disk not accessible") }
  }), { ...stats, cpuPct: 0, diskFreeGb: null })
})

test("shares one hardware sample across callers and expires it after ten seconds", async () => {
  const { createMachineStatsReader } = await import("../src/machine-telemetry.js")
  let time = 0
  let reads = 0
  const read = createMachineStatsReader({ now: () => time, read: async () => ({ ...stats, cpuPct: ++reads }) })
  const sample = read()
  assert.equal(sample, read())
  assert.equal((await sample).cpuPct, 1)
  time = 9_999
  assert.equal((await read()).cpuPct, 1)
  time = 10_000
  assert.equal((await read()).cpuPct, 2)
})

test("sends only remaining percentages, coalesces overlapping requests and caches for 10 seconds", async () => {
  const { createUsageReader } = await import("../src/machine-telemetry.js")
  let time = 0
  let calls = 0
  let finish
  let childInputClosed = false
  const read = createUsageReader({
    now: () => time,
    exec: (command, args, options) => {
      calls += 1
      assert.equal(command, "omp")
      assert.deepEqual(args, ["usage", "--json", "--redact", "--no-extensions"])
      assert.ok(options.timeout > 0)
      assert.ok(options.maxBuffer > 0)
      assert.equal(options.windowsHide, true)
      const result = new Promise((resolve) => { finish = (payload) => resolve({ stdout: JSON.stringify(payload) }) })
      result.child = { stdin: { end() { childInputClosed = true } } }
      return result
    }
  })
  const first = read()
  const concurrent = read()
  assert.equal(concurrent, first)
  assert.equal(calls, 1)
  assert.equal(childInputClosed, true)
  time = 4_000
  finish(fixture)
  assert.deepEqual(await first, usage)
  assert.deepEqual(await concurrent, usage)
  time = 13_999
  assert.deepEqual(await read(), usage)
  assert.equal(calls, 1)

  time = 14_000
  const refreshed = read()
  assert.equal(calls, 2)
  finish({ capacity: { "openai-codex": [pooled(18_000_000, 1, 0, { meter: "chat" }), pooled(604_800_000, 0, 0)] } })
  assert.deepEqual(await refreshed, { available: true, providers: { codex: { fiveHour: 0 } } })
})

test("makes missing OMP and malformed output unavailable without leaking process or account details", async () => {
  const { createUsageReader } = await import("../src/machine-telemetry.js")
  for (const exec of [
    async () => { throw Object.assign(new Error("private-path"), { code: "ENOENT", stderr: "private-token" }) },
    async () => ({ stdout: "private-token" }),
    async () => ({ stdout: JSON.stringify({ accountsWithoutUsage: ["private-id"] }) }),
    async () => ({ stdout: JSON.stringify({ capacity: { "openai-codex": [pooled(604_800_000, 1, 0.8, { meter: "gpt-reserve" })] } }) })
  ]) {
    assert.deepEqual(await createUsageReader({ exec })(), { available: false })
  }
})

test("uses exactly the configured Grok and Cursor subscription meters, not another account or its pool", async () => {
  const { createUsageReader } = await import("../src/machine-telemetry.js")
  const report = (provider, credentialId, limits) => ({ provider, metadata: { credentialId, email: "private" }, limits })
  const meter = (id, amount) => ({ id, amount })
  const reports = [
    report("xai-oauth", 7, [meter("xai-oauth:credits:1w", { usedFraction: 0 })]),
    report("xai-oauth", 8, [
      meter("xai-oauth:credits:1w", { remainingFraction: 0.17 }),
      meter("xai-oauth:product:grokbot:1w", { remainingFraction: 0 }),
      meter("unknown", { remainingFraction: 1 }),
    ]),
    report("cursor", 9, [
      meter("cursor:usd:individual-auto", { usedFraction: 0.25 }),
      meter("cursor:usd:individual-api", { usedFraction: NaN }),
    ]),
  ]
  const exec = async () => ({ stdout: JSON.stringify({ reports }) })
  assert.deepEqual(await createUsageReader({ exec, grokCredential: "8", cursorCredential: "9" })(), {
    available: true, providers: { grok: { weekly: 17, botWeekly: 0 }, cursor: { monthly: 75 } }
  })
  assert.deepEqual(await createUsageReader({ exec, grokCredential: "", cursorCredential: "missing" })(), {
    available: false
  })
})

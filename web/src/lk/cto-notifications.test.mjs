import assert from "node:assert/strict"
import test from "node:test"
import { ctoNotificationSource, muteCtoNotification } from "./cto-notifications.ts"
import { lkCanCreate, lkConnection, lkConnectionLabel, lkLaneTag } from "./machines.ts"

const daemon = { id: "machine_id", name: "renamed daemon" }
const connection = (port, host = "100.113.127.95") => ({ name: "renamed connection", config: { host, port } })

test("mute follows fleet and ops endpoints, even after a job is taken over or renamed", () => {
  for (const port of [5903, 5904]) {
    const source = ctoNotificationSource(connection(port), daemon)
    assert.equal(muteCtoNotification(false, source, "session_id", { sessionTitle: "Renamed after owner takeover" }), true)
    assert.equal(muteCtoNotification(true, source, "session_id"), false)
  }
  assert.equal(ctoNotificationSource(connection(1234, "internal"), { ...daemon, name: "fleet" }), "cto")
})

test("owner alerts and approvals don't depend on the CTO switch; personal sessions stay eligible", () => {
  const approvals = ctoNotificationSource(connection(5905, "ax42.tail833b45.ts.net"), { ...daemon, name: "fleet" })
  assert.equal(approvals, "approvals")
  assert.equal(muteCtoNotification(false, approvals, "job-123", { sessionTitle: "CTO · SSH admin" }), false)
  for (const port of [5900, 5901, 5906]) {
    const source = ctoNotificationSource(connection(port), daemon)
    assert.equal(muteCtoNotification(false, source, "provider_session_314", { sessionTitle: "Review CTO notes" }), false)
  }
})

test("CTO session IDs, titles and origins are recognized independently of the lane", () => {
  assert.equal(muteCtoNotification(false, "ordinary", "job-a3cb66b7"), true)
  for (const info of [
    { sessionTitle: "CTO · ops · Check evidence" },
    { sessionTitle: "ACP CTO · implement · Fix tests" },
    { sessionTitle: "Check evidence · job-a3cb66b7" },
    { origin: "cto" },
    { directory: "/home/fleet/work/task/job-abcdefghi" },
  ]) {
    assert.equal(muteCtoNotification(false, "ordinary", "native-id", info), true)
    assert.equal(muteCtoNotification(true, "ordinary", "native-id", info), false)
  }
})

test("a Timed connection is grouped under Server, offers OMP only and stays separate from Main", () => {
  for (const port of [4906, 5906]) {
    const topology = lkConnection(connection(port), daemon)
    assert.deepEqual(topology, { machine: "Server", lane: "timed" })
    assert.equal(lkConnectionLabel(topology), "Server · Timed")
    assert.equal(lkLaneTag(topology.lane), "Timed")
    assert.equal(lkCanCreate(topology, "omp"), true)
    assert.equal(lkCanCreate(topology, "codex"), false)
    assert.equal(ctoNotificationSource(connection(port), daemon), "ordinary")
  }
})

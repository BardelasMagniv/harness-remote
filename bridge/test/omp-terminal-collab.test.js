import assert from "node:assert/strict"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import test from "node:test"
import { createOmpTerminalCollab } from "../src/omp-terminal-collab.js"
import { ompLiveMessage } from "../src/omp-session-history.js"

const room = Buffer.alloc(16, 1).toString("base64url")
const key = Buffer.alloc(32, 2)
const token = Buffer.alloc(16, 3)
const sessionID = "parent-session"
const title = "Escalated Approval\nRead only\nYou have 60s to answer"

function fixture(t, access = "control") {
  let time = 0
  const host = { instanceId: "instance", sessionId: sessionID, generation: 1, access, cwd: "/workspace", relayConnected: true, inputRequired: true }
  const frames = []
  const link = `https://my.omp.sh/#${room}.${(access === "control" ? Buffer.concat([key, token]) : key).toString("base64url")}`
  const socket = {
    readyState: 1,
    send(bytes) {
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(4, 16))
      decipher.setAuthTag(bytes.subarray(-16))
      frames.push(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16, -16)), decipher.final()])))
    },
    close() { this.readyState = 3 },
    fromHost(frame) {
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", key, iv)
      this.onmessage({ data: Uint8Array.from(Buffer.concat([
        Buffer.alloc(4), iv, cipher.update(JSON.stringify(frame)), cipher.final(), cipher.getAuthTag()
      ])).buffer })
    }
  }
  let listed = [host], allowed = true
  const bridge = createOmpTerminalCollab({ command: "test-omp", now: () => time, allowed: (cwd) => allowed && cwd === "/workspace",
    read: async (_program, args) => ({ stdout: JSON.stringify(args[1] === "list"
      ? { version: 1, hosts: listed }
      : { version: 1, instanceId: host.instanceId, generation: host.generation, access, url: link }) }),
    connect: (url) => {
      assert.equal(url, `wss://my.omp.sh/r/${room}?role=guest`)
      return socket
    }
  })
  t.after(() => bridge.dispose())
  return { bridge, socket, frames, list: (hosts) => { time += 5_000; listed = hosts }, disallow: () => { time += 5_000; allowed = false } }
}

async function join(bridge, socket, id = sessionID) {
  await bridge.watch(sessionID)
  await new Promise(setImmediate)
  socket.onopen()
  socket.fromHost({ t: "welcome", proto: 3, header: { id } })
}

test("relays each real request once, preserves exact choices, and waits for native dismissal", async (t) => {
  const { bridge, socket, frames } = fixture(t)
  const accepts = (directory) => directory === "/workspace"
  await join(bridge, socket)
  assert.deepEqual(frames[0], { t: "hello", proto: 3, name: "LK Chats", writeToken: token.toString("base64url") })
  socket.fromHost({ t: "ui-request", request: { kind: "select", reqId: 1, title, options: ["Allow Once", "Reject"] } })
  const [ask] = await bridge.questions(accepts)
  assert.equal(ask.questions[0].question, title)
  assert.deepEqual(ask.form.fields[0].options.map(({ value }) => value), ["Allow Once", "Reject"])
  await assert.rejects(bridge.reply(ask.id, [["Always"]], accepts), /Choose one/)
  assert.equal(await bridge.reply(ask.id, [["Reject"]], () => false), false)
  assert.equal(await bridge.reply(ask.id, [{ values: ["Allow Once"] }], accepts), true)
  assert.equal(await bridge.reply(ask.id, [["Reject"]], accepts), false)
  assert.deepEqual(frames.at(-1), { t: "ui-response", reqId: 1, value: "Allow Once" })
  assert.equal((await bridge.questions(accepts)).length, 1)
  socket.fromHost({ t: "ui-request-end", reqId: 1 })
  assert.deepEqual(await bridge.questions(accepts), [])
  socket.fromHost({ t: "ui-request", request: { kind: "editor", reqId: 2, title: "Enter detail", prefill: "suggestion" } })
  const [editor] = await bridge.questions(accepts)
  assert.equal(editor.form.fields[0].default, "suggestion")
  assert.equal(await bridge.reply(editor.id, [{ values: ["שלום"] }], accepts), true)
  assert.equal(frames.at(-1).value, "שלום")
  await bridge.control(sessionID, { t: "prompt", text: "continue" })
  assert.deepEqual(frames.at(-1), { t: "prompt", text: "continue" })
  await bridge.control(sessionID, { t: "abort" })
  assert.deepEqual(frames.at(-1), { t: "abort" })
})

test("offers the full plain-text context and exact decisions for extension and native approvals", async (t) => {
  const { bridge, socket } = fixture(t)
  await join(bridge, socket)
  const context = "Tool: bash\nAction: printf '<review>'\nReason: read only\nRecap: [text](https://example.invalid)"
  const requests = [
    { kind: "select", reqId: 1, title: `Escalated Approval\n${context}`,
      options: ["Allow Once", "Allow Always This Exact Action", "Reject", "Reject With Reason"] },
    { kind: "select", reqId: 2, title: `Tool permission\n${context}`, approval: true,
      options: [{ label: "Approve", description: "Only once" }, "Deny"] },
    { kind: "select", reqId: 3, title: "Regular terminal question", options: ["Next"] }
  ]
  for (const request of requests) socket.fromHost({ t: "ui-request", request })
  const [escalation, native, question] = await bridge.questions(() => true)
  for (const [ask, request] of [[escalation, requests[0]], [native, requests[1]]]) {
    assert.equal(ask.form.presentation, "terminal-approval")
    assert.equal(ask.form.fields[0].question, request.title)
    assert.equal(ask.questions[0].question, request.title)
    assert.deepEqual(ask.form.fields[0].options.map(({ label, value }) => [label, value]),
      request.options.map((option) => typeof option === "string" ? [option, option] : [option.label, option.label]))
  }
  assert.equal(native.form.fields[0].options[0].description, "Only once")
  assert.equal(question.form.presentation, undefined)
  assert.equal(question.form.message, "")
})

test("announces a durable Collab guest prompt as a transcript update", async (t) => {
  const { bridge, socket } = fixture(t)
  await join(bridge, socket)
  const events = []
  t.after(bridge.subscribe((event) => events.push(event)))
  socket.fromHost({ t: "entry", entry: {
    type: "custom_message", customType: "collab-prompt", display: true, attribution: "user", content: "Guest prompt"
  } })
  socket.fromHost({ t: "entry", entry: {
    type: "custom_message", customType: "irc:incoming", display: true, content: "Background event"
  } })
  assert.deepEqual(events, [{ type: "message.updated", sessionId: sessionID }])
})

test("never exposes a different session or grants writes in a view room or after withdrawal", async (t) => {
  const view = fixture(t, "view")
  await join(view.bridge, view.socket)
  assert.equal(view.frames[0].writeToken, undefined)
  view.socket.fromHost({ t: "ui-request", request: { kind: "editor", reqId: 1, title } })
  assert.deepEqual(await view.bridge.questions(() => true), [])
  await assert.rejects(view.bridge.control(sessionID, { t: "abort" }))
  const changed = fixture(t)
  await join(changed.bridge, changed.socket, "successor-session")
  assert.equal(changed.socket.readyState, 3)
  changed.disallow()
  assert.equal((await changed.bridge.index()).size, 0)
  await assert.rejects(changed.bridge.control(sessionID, { t: "abort" }))
  const retired = fixture(t)
  await join(retired.bridge, retired.socket)
  retired.list([])
  assert.equal((await retired.bridge.index()).size, 0)
  assert.equal(retired.socket.readyState, 3)
})

test("adds a streaming assistant delta without duplicating the durable reply", async (t) => {
  const { bridge, socket } = fixture(t)
  await join(bridge, socket)
  const message = { role: "assistant", timestamp: 100, content: [{ type: "text", text: "Streaming" }] }
  socket.fromHost({ t: "event", event: { type: "message_update", message } })
  const guest = await bridge.watch(sessionID)
  const messages = ompLiveMessage([], guest.stream, sessionID)
  assert.equal(messages[0].parts[0].text, "Streaming")
  assert.equal(ompLiveMessage(messages, guest.stream, sessionID), messages)
  socket.fromHost({ t: "entry", entry: { type: "message", message } })
  assert.equal(guest.stream, undefined)
})

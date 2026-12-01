import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import test from "node:test"
import { answerAcpQuestion, parseAcpQuestion } from "../src/acp-questions.js"
import { AcpService } from "../src/acp-service.js"

const fixture = JSON.parse(readFileSync(new URL("./fixtures/omp-ask-19.3.0.json", import.meta.url)))
const { elicitation: { params }, toolCall: { rawInput: { html } } } = fixture

test("preserves OMP's raw form, fallback context and on-wire control choices", () => {
  const metadata = { example: "carried through" }
  const { form, questions } = parseAcpQuestion({ ...params, _meta: metadata }, html)
  assert.equal(form.html, html)
  assert.equal(form.message, params.message)
  assert.equal(form._meta, metadata)
  assert.equal(form.fields[0].required, true)
  assert.equal(form.fields[0].default, "a")
  assert.equal(form.fields[0].other, "route__other")
  assert.deepEqual(form.fields[1].default, ["x"])
  assert.equal(form.fields[2].default, "blue")
  assert.deepEqual(form.fields[3].default, ["red"])
  assert.equal(form.fields.find(({ key }) => key === "details").default, "Initial details")
  assert.deepEqual(questions[0].options.map(({ label }) => label), ["Alpha route", "Beta route"])
  assert.equal(parseAcpQuestion(params).form.html, undefined)
})

test("omits all unanswered keys, even required fields, and preserves typed values and Other", () => {
  const { fields } = parseAcpQuestion(params, html)
  const answer = (answers) => ({ ...answerAcpQuestion(fields, answers).content })
  assert.deepEqual(answer([]), {})
  assert.deepEqual(answer([[], { values: ["y"], other: "Y tag" }, [], [], [], { values: ["0"] }]), {
    tags: ["y"], tags__other: "Y tag", count: 0
  })
  assert.deepEqual(answer([{ values: [], other: "Alpha route" }]), { route__other: "Alpha route" })
  assert.deepEqual(answer([["Alpha route"], ["Y tag"]]), { route: "a", tags: ["y"] })
  assert.throws(() => answer([{ values: ["a"], other: "another" }]), /Choose an option/)
  assert.throws(() => answer([{ values: ["unknown"] }]), /Invalid question answer/)
})

test("first publishes the rich card when the ask announcement follows elicitation", async () => {
  const replies = []
  const adapter = Object.assign(new EventEmitter(), {
    async start() {},
    async request() { return { sessionId: params.sessionId } },
    replyQuestion(id, response) { replies.push([id, { ...response, ...(response.content && { content: { ...response.content } }) }]) }
  })
  const service = new AcpService(adapter)
  await service.createSession({ directory: "/ask-test" })
  const eventTypes = []
  service.subscribe((event) => eventTypes.push(event.type))
  const toolCall = (toolCallId) => adapter.emit("notification", { method: "session/update", params: {
    sessionId: params.sessionId, update: { ...fixture.toolCall, toolCallId }
  } })
  adapter.emit("question-request", { id: 4, params })
  assert.deepEqual(service.questions("/ask-test"), [])
  assert.deepEqual(eventTypes, [])
  toolCall("call-partial")
  const [{ id, form }] = service.questions("/ask-test")
  assert.equal(form.html, html)
  assert.deepEqual(eventTypes, ["question.asked"])
  toolCall("call-decline")
  adapter.emit("question-request", { id: 5, params })
  const [, second] = service.questions("/ask-test")
  assert.equal(second.form.html, html)
  assert.equal(service.replyQuestion(id, [[], { values: ["y"] }], "/ask-test"), true)
  assert.equal(service.replyQuestion(second.id, null, "/ask-test"), true)
  assert.deepEqual(replies, [[4, { action: "accept", content: { tags: ["y"] } }], [5, { action: "decline" }]])
  assert.deepEqual(service.questions("/ask-test"), [])
})

test("publishes an elicitation without a tool announcement and enriches it if HTML arrives late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const adapter = Object.assign(new EventEmitter(), {
    async start() {},
    async request() { return { sessionId: params.sessionId } }
  })
  const service = new AcpService(adapter)
  await service.createSession({ directory: "/ask-test" })
  adapter.emit("question-request", { id: 4, params })
  assert.deepEqual(service.questions("/ask-test"), [])
  t.mock.timers.tick(250)
  const [fallback] = service.questions("/ask-test")
  assert.equal(fallback.form.html, undefined)
  adapter.emit("notification", { method: "session/update", params: { sessionId: params.sessionId, update: fixture.toolCall } })
  const [rich] = service.questions("/ask-test")
  assert.equal(rich.id, fallback.id)
  assert.equal(rich.form.html, html)
})

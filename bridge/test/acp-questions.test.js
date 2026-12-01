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

test("associates the raw form with the same card when OMP announces it after elicitation", async () => {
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
  const [{ id }] = service.questions("/ask-test")
  assert.equal(service.questions("/ask-test")[0].form.html, undefined)
  toolCall("call-partial")
  assert.equal(service.questions("/ask-test")[0].id, id)
  assert.equal(service.questions("/ask-test")[0].form.html, html)
  assert.equal(eventTypes.filter((type) => type === "question.asked").length, 2)
  toolCall("call-decline")
  adapter.emit("question-request", { id: 5, params })
  const [, second] = service.questions("/ask-test")
  assert.equal(second.form.html, html)
  assert.equal(service.replyQuestion(id, [[], { values: ["y"] }], "/ask-test"), true)
  assert.equal(service.replyQuestion(second.id, null, "/ask-test"), true)
  assert.deepEqual(replies, [[4, { action: "accept", content: { tags: ["y"] } }], [5, { action: "decline" }]])
  assert.deepEqual(service.questions("/ask-test"), [])
})

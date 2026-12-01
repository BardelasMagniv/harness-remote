import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TaskDeskMessageContent } from '../components/taskdesk-message-content.tsx'
import { LkToolOutput } from './tool-output.ts'
import { taskDeskLiveEvent } from '../taskdesk-live-events.ts'
import { readFileSync } from 'node:fs'

const conversation = readFileSync(new URL('../components/taskdesk-conversation.tsx', import.meta.url), 'utf8')
const styles = readFileSync(new URL('./lk-chats.css', import.meta.url), 'utf8')
assert.match(conversation, /data-lk-awaiting-answer=\{compactComposer && Boolean\(beforeComposer\) \|\| undefined\}/)
assert.match(styles, /\[data-lk-awaiting-answer\]\s*>\s*\.uw-composer-shell\s*\{\s*display:\s*none\s*!important/)

const source = { sessionID: 'chat', messageID: 'reply', partID: 'tool' }
const parts = [
  { id: 'idea', type: 'reasoning', text: 'I will check these files.', time: { start: 1000, end: 13000 } },
  { id: 'tool', type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'pnpm test' }, output: 'First line\n' + 'z'.repeat(2048), time: { start: 13000, end: 16200 }, metadata: { exitCode: 0 } }, lkTruncated: { field: 'state.output', bytes: 4096 }, lkSource: source }
]
const render = (parts, active, latestPart, lk = true, stop) => renderToStaticMarkup(createElement(LkToolOutput.Provider, { value: async () => parts[1] }, createElement(TaskDeskMessageContent, {
  message: { info: { id: 'reply', role: 'assistant', sessionID: 'chat', time: { created: 1000 } }, taskdesk: { active, stop }, parts }, lk, latestPart, onContinue: () => {}
})))

const thinking = render(parts.slice(0, 1), true, 'idea')
assert.match(thinking, /aria-expanded="true"/)
assert.match(thinking, /I will check these files/)
const tool = render(parts, true, 'tool')
assert.match(tool, /aria-expanded="false"[^>]*>.*?Thought for 12s/)
assert.doesNotMatch(tool, /I will check these files/)
assert.match(tool, /aria-expanded="true"[^>]*>.*?pnpm test/)
assert.match(tool, /3\.2s/)
assert.match(tool, /exit 0/)
assert.match(tool, /Show full output/)
assert.match(tool, /First line/)
assert.doesNotMatch(tool, /z{1025}/)
const completed = render([parts[0], { id: 'progress', type: 'text', text: 'Here is my plan.' }, parts[1], { id: 'final', type: 'text', text: 'The checks passed.' }], false)
assert.equal((completed.match(/aria-expanded="false"/g) || []).length, 2)
assert.doesNotMatch(completed, /First line|I will check these files|aria-expanded="true"/)
assert.match(completed, /The checks passed/)
assert.match(completed, /Here is my plan/)
const interrupted = render(parts, false, undefined, true, { reason: 'cancelled' })
assert.match(interrupted, /Stopped:/)
assert.match(interrupted, /cancelled/)
assert.match(interrupted, />Continue<\/button>/)
const noMessage = render([], false, undefined, true, { reason: 'Finished without a message', normalEnd: true })
assert.match(noMessage, /Finished without a message/)
assert.doesNotMatch(noMessage, />Continue<\/button>/)
assert.match(render([], false, undefined, true, { reason: 'error', error: 'Upstream disconnected' }), /— Upstream disconnected/)
assert.deepEqual(taskDeskLiveEvent(undefined, { type: 'session.updated', properties: {
  sessionID: 'chat', turnCompletion: { stopReason: 'max_tokens', errorMessage: 'The provider disconnected' }
} })?.turnCompletion, { stopReason: 'max_tokens', errorMessage: 'The provider disconnected' })
assert.deepEqual(taskDeskLiveEvent(undefined, { type: 'session.updated', sessionId: 'chat', turnCompletion: { stopReason: 'cancelled' } })?.turnCompletion, { stopReason: 'cancelled' })
assert.equal(taskDeskLiveEvent(undefined, { type: 'message.updated', properties: {
  sessionID: 'chat', turnCompletion: { stopReason: 'cancelled' }
} })?.turnCompletion, undefined)
assert.doesNotMatch(render(parts, true, 'tool', false), /lk-activity-block/)
console.log('LK inline thinking, tool preview, and closed history rendered as expected')

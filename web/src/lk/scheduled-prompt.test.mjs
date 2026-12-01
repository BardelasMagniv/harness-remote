import assert from 'node:assert/strict'
import test from 'node:test'
import { delayMinutes, scheduledCountdown } from './scheduled-prompt-time.ts'

test('timed steer accepts only whole delays of one minute to one day', () => {
  for (const minutes of ['5', '10', '15', '30', '1440']) assert.equal(delayMinutes(minutes), Number(minutes))
  for (const invalid of ['', '0', '-1', '5.1', '2e1', '1441', 'x']) assert.equal(delayMinutes(invalid), null)
})

test('countdown rounds up until the server is due, never claiming delivery', () => {
  assert.equal(scheduledCountdown(302_001, 2_000), '5:01')
  assert.equal(scheduledCountdown(301_001, 2_000), '5:00')
  assert.equal(scheduledCountdown(2_001, 2_000), '0:01')
  assert.equal(scheduledCountdown(2_000, 2_001), 'Due now')
  assert.equal(scheduledCountdown(3_600_000, 0), '60:00')
})

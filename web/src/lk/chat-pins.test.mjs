import assert from 'node:assert/strict'
import test from 'node:test'
import { migratePins, partitionPinned, togglePin } from './chat-pins.ts'

test('both sections preserve the newest-first list order', () => {
  const recent = [{key:'b'}, {key:'a'}, {key:'c'}]
  assert.deepEqual(partitionPinned(recent, ['a','missing','b']), { pinned:[recent[0],recent[1]], recent:[recent[2]] })
  assert.deepEqual(togglePin(['a','b'],'a'), ['b'])
  assert.deepEqual(togglePin(['a','b'],'c'), ['c','a','b'])
})

test('a per-daemon pin follows the deduplicated server session and stays pinned while waiting', () => {
  const row = { key: 'ax42\0claude\0id', status: 'needs', accounts: [{ machineId: 'daemon-2', backend: 'claude', sessionId: 'id' }] }
  const pins = migratePins(['daemon-2\0claude\0id', row.key], [row])
  assert.deepEqual(pins, [row.key])
  assert.deepEqual(partitionPinned([row], pins), { pinned: [row], recent: [] })
})

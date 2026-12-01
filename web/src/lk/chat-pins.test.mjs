import assert from 'node:assert/strict'
import test from 'node:test'
import { chatPinKey, partitionPinned, splitChatSections, togglePin } from './chat-pins.ts'

test('pins use the grouped native identity or a company agent ref, never a native route', () => {
  assert.equal(chatPinKey({ key: 'shared\0omp\0session', routeKey:'alternate' }), 'shared\0omp\0session')
  assert.equal(chatPinKey({ agentRef:'ceo' }), 'company:ceo')
})
test('pins sort by pin order and remove exactly those rows from Recent', () => {
  const recent = [{key:'b'}, {key:'a'}, {key:'c'}]
  assert.deepEqual(partitionPinned(recent, ['a','missing','b']), { pinned:[recent[1],recent[0]], recent:[recent[2]] })
  assert.deepEqual(togglePin(['a','b'],'a'), ['b'])
  assert.deepEqual(togglePin(['a','b'],'c'), ['c','a','b'])
})

test('a pinned chat needing an answer appears only in Needs you and returns to Pinned once answered', () => {
  const waiting = { key: 'native', status: 'needs', updatedAt: 40 }
  const company = { agentRef: 'ceo', updatedAt: 30 }
  const recent = { key: 'older', status: 'idle', updatedAt: 10 }
  const pins = ['native', 'company:ceo']
  assert.deepEqual(splitChatSections([waiting, recent], [company], pins), {
    needs: [waiting], pinned: [company], recent: [recent]
  })
  const answered = { ...waiting, status: 'idle' }
  assert.deepEqual(splitChatSections([answered, recent], [company], pins), {
    needs: [], pinned: [answered, company], recent: [recent]
  })
})

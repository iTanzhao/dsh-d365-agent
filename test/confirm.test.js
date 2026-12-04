import { test } from 'node:test'
import assert from 'node:assert/strict'

import { askApproval } from '../lib/confirm.js'

const exec = { agent: 'lead', callId: 'call-1' }

test('missing confirmation surface refuses the write', async () => {
  await assert.rejects(() => askApproval({}, exec, { header: 't', question: 'q' }), (error) => error.code === 'approval-required')
})

test('approval requires an interactive agent', async () => {
  const ctx = { userQuestions: { ask: async () => ({}) } }
  await assert.rejects(() => askApproval(ctx, {}, { header: 't', question: 'q' }), (error) => error.code === 'interactive-required')
})

test('approve returns true, cancel returns false', async () => {
  const approveCtx = { userQuestions: { ask: async () => ({ answers: [{ id: 'confirm', selected: ['批准执行'] }] }) } }
  assert.equal(await askApproval(approveCtx, exec, { header: 't', question: 'q' }), true)
  const cancelCtx = { userQuestions: { ask: async () => ({ answers: [{ id: 'confirm', selected: ['取消'] }] }) } }
  assert.equal(await askApproval(cancelCtx, exec, { header: 't', question: 'q' }), false)
})

test('host failures are translated to approval-required', async () => {
  const ctx = {
    get: (name) => name === 'userQuestions'
      ? { ask: async () => { throw Object.assign(new Error('no provider'), { code: 'NO_PROVIDER' }) } }
      : undefined,
  }
  await assert.rejects(() => askApproval(ctx, exec, { header: 't', question: 'q' }), (error) => error.code === 'approval-required')
})

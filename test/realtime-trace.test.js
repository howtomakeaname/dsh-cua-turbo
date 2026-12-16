import test from 'node:test'
import assert from 'node:assert/strict'
import { trace } from '../bench/realtime/trace.js'

test('separate raw Seed events, accepted calls, allowed tool requests and actual inputs', () => {
  const seed = { event: 'seed', tools: [{ name: 'computer_use_1' }] }
  const record = { speech: 1000, turns: [['seed', 'computer_use', 'unverified']], events: [
    { ...seed, time: 960 }, { event: 'request', allowed: true }, { event: 'request', allowed: false },
    { event: 'native', method: 'getState', time: 1015 }, { event: 'native', method: 'screenshot', time: 1018 },
    { event: 'native', method: 'paste', time: 1050 }, { event: 'receipt', error: true },
    { ...seed, time: 1150 }, { event: 'ack', statuses: ['busy'], time: 1160 },
    { event: 'ack', statuses: ['unverified'], time: 1350 },
  ] }
  assert.deepEqual(trace(record), {
    seedCalls: 2, accepted: 1, dshRequests: 1, nativeRequests: 1, toolErrors: 1,
    afterSpeechMs: { tool: -40, firstInput: 50, receipt: 350 },
  })
})

test('a local continuation, observation or spoken success does not count as a native Seed call', () => {
  const record = { speech: 1, turns: [['continuation', 'computer_use', 'observed']], events: [
    { event: 'seed', tools: [{ name: 'open_app_1' }] }, { event: 'native', method: 'listWindows' },
    { event: 'panel', message: 'done' },
  ] }
  const result = trace(record)
  assert.deepEqual(result.afterSpeechMs, { tool: null, firstInput: null, receipt: null })
  assert.equal(result.seedCalls + result.accepted + result.nativeRequests, 0)
})

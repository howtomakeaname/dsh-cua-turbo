import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evidence, score } from '../bench/realtime/score.js'

const rows = JSON.parse(readFileSync(new URL('../bench/realtime/desktop.json', import.meta.url)))

test('Desktop scores use fixture inputs and receipts, including unsuccessful model attempts', () => {
  const trials = (task, mode) => rows.filter(r => r.name === task && r.mode === mode).map(score)
  const baseline = trials('early', 'model')
  assert.deepEqual(baseline.map(t => t.afterSpeechMs), [1583, 1640, 1536])
  assert.ok(baseline.every(t => t.opened && !t.success))
  const [early] = trials('early', 'local-navigation')
  assert.ok(early.success)
  assert.equal(early.firstMs, 3590)
  assert.equal(early.afterSpeechMs, -6350)
  assert.deepEqual(trials('silent', 'model').map(t => t.success && t.afterReadyMs), [1040, 1157])
  assert.deepEqual(trials('blue', 'model').map(t => t.success), [false, false, false, false])
  const changed = trials('blue', 'local-correction')
  assert.deepEqual(changed.map(t => t.success && t.afterCorrectionMs), [1773, 1706])
  assert.deepEqual(changed.map(t => t.cancelMs), [555, 794])
  assert.ok(rows.filter(r => r.name === 'blue').every(r => score(r).oldClicks === 0))
})

test('no cross-trial credit, transcript retention or credit for duplicate and stale inputs', () => {
  const trial = { source: 'seed-online', name: 'early', frames: 4,
    events: [[100, 'audio-start'], [140, 'private'], [350, 'audio-end'], [400, 'trial-end']] }
  const reset = '80 input=重置\n'
  const click = '200 input=打开目录\n210 state=目录已打开\n'
  const data = evidence(trial, reset + click + '410 input=绿色')
  assert.equal(score(data).success, true)
  assert.ok(!JSON.stringify(data).includes('private'))
  assert.throws(() => evidence(trial, click), /reset/)
  for (const events of ['180 input=重置\n' + click, click + click, '200 input=打开目录', '90 input=蓝色\n' + click]) {
    assert.equal(score(evidence(trial, reset + events)).success, false)
  }
  const corrected = rows.find(r => r.mode === 'local-correction')
  assert.equal(score({ ...corrected, fixture: [...corrected.fixture, [10500, 'input=蓝色']] }).success, false)
  assert.equal(score({ ...corrected, fixture: [] }).success, false)
})

test('the separate DSH profile reproduces each interaction with a real window', () => {
  const rows = JSON.parse(readFileSync(new URL('../bench/realtime/isolated.json', import.meta.url)))
  const results = rows.map(score)
  assert.deepEqual(results.map(r => r.success), [true, true, true])
  assert.deepEqual([results[0].afterSpeechMs, results[1].afterReadyMs, results[2].afterCorrectionMs],
    [-6555, 799, 1545])
})

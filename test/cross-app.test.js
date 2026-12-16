import { test } from 'node:test'
import assert from 'node:assert/strict'
import { grade, request, tasks, validateInitial } from '../bench/cross-app/cases.js'
import { guard } from '../bench/cross-app/host.js'
import { comparison } from '../bench/cross-app/report.js'
import { score } from '../bench/online/report.js'

function fixture(task, index = 0) {
  const spec = tasks[task](index)
  const initial = spec.parts.map((part) => {
    if (part.original) return part.original
    if (part.task === 'web') return { values: ['', '', '', '', '', false, false, true], booked: '', locked: false }
    const cells = {}
    for (const [i, line] of part.lines.entries())
      for (const [j, value] of line.entries())
        cells['ABCD'[j] + (i + 1)] = typeof value === 'string' ? { text: value } : { number: value }
    return { cells, sheets: ['Order'] }
  })
  validateInitial(spec, initial)
  const after = structuredClone(initial)
  for (const [i, part] of spec.parts.entries()) {
    if (part.task === 'writer') after[i] = [...part.expected]
    if (part.task === 'web') after[i] = { values: [...part.values], booked: part.booked, locked: true }
    if (part.task === 'calc') {
      for (const [j, rate] of part.rates.entries()) {
        const row = j + 2
        after[i].cells['D' + row] = {
          formula: 'of:=' + rate + '*([.B' + row + ']-[.C' + row + '])',
          number: part.charges[j],
        }
      }
      after[i].cells.D5 = { formula: 'of:=SUM([.D2:.D4])', number: part.total }
    }
  }
  return { spec, initial, after, check: () => grade(spec, initial, after) }
}

test('both arms get identical task constraints, never answers or step templates', () => {
  for (const task of Object.keys(tasks))
    for (let i = 0; i < 6; i++) {
      const { spec, initial, after, check } = fixture(task, i)
      const apps = spec.parts.map((part, j) => ({
        name: part.task,
        selector: String(j + 1),
        windowId: String(100 + j),
      }))
      const base = request(spec, apps, 'builtin')
      assert.equal(base.replace('cua_run_code', 'cua_flow'), request(spec, apps, 'flow'))
      assert.doesNotMatch(base, /replacements|\.pressKey|\.getWindow|\.getAccessibilityTree|op="batch"/)
      assert.equal(check().correct, true)
      assert.equal(grade(spec, initial, initial).completed, 0)
      assert.throws(() => validateInitial(spec, after))
      after[0][0] = 'Changed source'
      assert.equal(check().correct, false)
    }
})

test('freight checks saved calculations, dependencies and untouched cells', () => {
  const { after, check } = fixture('freight', 1)
  const { cells } = after[2]
  assert.equal(cells.D5.number, 308)
  const formula = cells.D2.formula
  for (const wrong of [null, 'of:=80', 'of:=5*([.B3]-[.C3])', 'of:=5*[.B2]-[.C2]']) {
    cells.D2.formula = wrong
    assert.equal(check().completed, 5)
  }
  cells.D2.formula = formula
  cells.Z1 = { number: 0 }
  assert.equal(check().preserved, false)
  delete cells.Z1
  cells.D4.number++
  assert.equal(check().correct, false)
})

test('bulletin checks next day, private reference and preserved lines independently', () => {
  const { after, check } = fixture('bulletin', 2)
  assert.ok(after[1].includes('Start: May 15 06:30'))
  assert.ok(after[2].includes('Reference: T-651'))
  after[1].push('Private')
  assert.equal(check().preserved, false)
  assert.equal(check().correct, false)
  after[1].pop()
  after[2][2] = 'Reference: T-060'
  assert.equal(check().completed, 8)
})

test('a fabricated receipt, unchecked option or repeated save cannot pass', () => {
  const { after, check } = fixture('booking')
  after[1].locked = false
  assert.equal(check().completed, 11)
  after[1].locked = true
  after[1].values[7] = true
  assert.equal(check().correct, false)
  after[1].values[7] = false
  const row = { group: 'builtin', end: 'completed', tools: ['cua_run_code'], requiredSaves: 1 }
  assert.equal(score(row, { correct: check().correct, attempts: 2, mistakes: 1 }).success, false)
})

test('native and plugin operations stay within isolated windows across both snapshot scopes', () => {
  const agent = {}
  const app = { task: 'writer', windowId: '9' }
  const ref = { task: 'text', windowId: '8' }
  const state = {
    appHandle: 'doc',
    windowId: '9',
    focusedWindowId: '9',
    snapshotId: 'win',
    tree: '- [1] AXTextArea = "abc"',
  }
  const trial = {
    agent,
    targets: new Map([
      ['20', app],
      ['21', ref],
    ]),
    row: { group: 'flow', tools: [] },
    handles: new Map([
      ['doc', app],
      ['read', ref],
    ]),
    states: new Map([
      ['doc', { ...state, snapshotId: 'app' }],
      ['read', { ...state, windowId: '8', focusedWindowId: '8' }],
    ]),
    snapshots: new Map([['win', state]]),
  }
  const check = (method, params) => guard({ name: 'cua', agent, arguments: { method, params } }, trial)
  const envelope = (steps) => guard({ name: 'cua_flow', agent, arguments: { op: 'batch', steps } }, trial)
  const read = { op: 'observe', app: '20', windowId: '9' }
  assert.equal(envelope([read, { ...read, app: '21', windowId: '8' }]), undefined)
  assert.ok(envelope([read, { ...read, app: '111' }]))
  assert.ok(envelope([read, { ...read, windowId: '8' }]))
  assert.ok(envelope([read, { ...read, vision: true }]))
  for (const group of ['builtin', 'flow']) {
    trial.row.group = group
    assert.equal(check('getState', { appHandle: 'read' }), undefined)
    assert.ok(check('getState', { appHandle: 'read', windowId: '9' }))
    assert.ok(check('paste', { appHandle: 'read', text: 'bad' }))
    const click = { appHandle: 'doc', windowId: '9', elementId: '1', snapshotId: 'win' }
    assert.equal(check('click', click), undefined)
    assert.ok(check('click', { ...click, snapshotId: 'unknown' }))
    assert.ok(check('click', { ...click, useSystemInput: true }))
    assert.ok(check('click', { ...click, appHandle: 'read' }))
    assert.ok(check('pressKey', { appHandle: 'doc', key: 'q', modifiers: ['command'] }))
    assert.equal(check('pressKey', { appHandle: 'doc', key: 's', modifiers: ['command'] }), undefined)
  }
  trial.row.group = 'builtin'
  assert.ok(envelope([read]))
})

test('the focus diagnostic permits only activation of a known test process, never system keys', () => {
  const agent = {}
  const app = { task: 'calc', windowId: 'w' }
  const trial = {
    agent,
    targets: new Map([['1', app]]),
    row: { group: 'flow', tools: [] },
    handles: new Map([['doc', app]]),
    states: new Map(),
    snapshots: new Map(),
  }
  const activate = (appHandle) =>
    guard({ name: 'cua', agent, arguments: { method: 'activate', params: { appHandle } } }, trial)
  const request = (plan) =>
    guard({ name: 'cua_flow', agent, arguments: { op: 'act', mode: 'drive', app: '1', plan } }, trial)
  assert.ok(activate('doc'))
  assert.ok(request('activate'))
  trial.activate = true
  assert.equal(activate('doc'), undefined)
  assert.equal(request('activate'), undefined)
  assert.ok(activate('other'))
  assert.ok(request('activate\nkey enter'))
  assert.ok(
    guard(
      {
        name: 'cua',
        agent,
        arguments: { method: 'pressKey', params: { useSystemInput: true, appHandle: 'doc' } },
      },
      trial,
    ),
  )
})

test('labeled inputs clarify the source without leaking answers in the user request', () => {
  const spec = tasks.bulletin(4, { labeled: true })
  assert.equal(spec.parts[0].original[0], 'Service: Cobalt')
  const apps = spec.parts.map((p, k) => ({ name: p.task, selector: String(k + 1), windowId: String(k + 5) }))
  assert.doesNotMatch(request(spec, apps, 'flow', { activate: true }), /Cobalt|Asha|T-689/)
  assert.equal(
    request(spec, apps, 'flow', { activate: true }).replace('cua_flow', 'cua_run_code'),
    request(spec, apps, 'builtin', { activate: true }),
  )
})

test('an early failure or a missing acknowledgement can never win paired completion time', () => {
  const route = {
    suite: 'cross-app',
    tasks: ['alpha', 'beta', 'gamma'],
    repetitions: 1,
    groups: ['builtin', 'flow'],
  }
  const lines = ['ROUTE ' + JSON.stringify(route)]
  for (const task of route.tasks)
    for (const group of route.groups) {
      const ok = task === 'alpha' || group === 'builtin'
      const ack = task === 'beta' && !ok ? null : 10
      lines.push(
        'TRIAL ' +
          JSON.stringify({
            task,
            group,
            pair: 1,
            tools: ['tool'],
            denied: [],
            ops: [],
            requiredSaves: 1,
            required: 1,
            completed: Number(ok),
            correct: ok,
            success: ok,
            claimed: true,
            preserved: true,
            sourceIntact: true,
            adherent: true,
            firstMs: 9,
            firstReceiptMs: ack,
            totalMs: group === 'builtin' ? 200 : ok ? 120 : 60,
            lastSaveMs: ok ? 100 : null,
          }),
      )
    }
  const data = comparison(lines.join('\n'))
  assert.equal(data.arms.flow.falseDone, 2)
  assert.equal(data.arms.flow.firstReceiptMs.n, 2)
  assert.equal(data.firstReceipt.bothPassed, 2)
  assert.equal(data.completion.bothPassed, 1)
  assert.equal(data.completion.medianDeltaMs, -80)
  assert.equal(data.saved.bothPassed, 1)
  assert.throws(() => comparison(lines.slice(0, -1).join('\n')))
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../src/run.js'
import { connect } from '../src/connection.js'
import { caps, fixture, output, finish } from './fixture.js'

const execute = (driver, args, signal = new AbortController().signal) =>
  run({ op: 'act', mode: 'background', app: 'Fixture', timeoutMs: 2, ...args }, driver, signal)
const inputs = d => d.calls.filter(c => d.caps.methods.includes(c.method))

test('preview and guide emit steps without input, wait or approval', async () => {
  for (const mode of [undefined, 'guide']) {
    const d = fixture()
    const result = await execute(d, { plan: 'find Increment\nclick 14 24\nwait 2000', mode })
    assert.equal(result.status, mode ?? 'preview')
    assert.equal(result.trace[1].approval, true)
    assert.equal(result.windowId, 'main')
    assert.deepEqual(inputs(d), [])
    assert.deepEqual(d.approvals, [])
  }
})

test('validate full static batch before any host call', async () => {
  const d = fixture()
  await assert.rejects(execute(d, { plan: 'invoke 1\nunsupported' }))
  await assert.rejects(execute(d, { plan: 'invoke 1', mode: null }))
  await assert.rejects(execute(d, { plan: 'invoke 1', rounds: 7 }))
  assert.equal(d.calls.length, 0)
})

test('multiple visible windows, unknown lock and mismatched frame block inputs', async () => {
  const d = fixture()
  d.windows.push({ windowId: 'other', isOnScreen: true })
  assert.equal((await execute(d, { plan: 'invoke 1' })).status, 'select-window')
  assert.equal((await execute(d, { plan: 'invoke 1', frame: 'stale', windowId: 'main' })).status, 'stale')
  d.caps.sessionLocked = null
  await assert.rejects(execute(d, { plan: 'invoke 1' }), /unlocked/)
  assert.deepEqual(inputs(d), [])
})

test('fresh state verifies inputs, avoids replay on a satisfied condition and masks secure fields', async () => {
  const d = fixture()
  d.tree += '\n- [4] AXSecureTextField "hidden"'
  const args = { plan: 'find Increment', until: 'Count 1' }
  const result = await execute(d, args)
  assert.equal(result.status, 'matched')
  assert.ok(!result.tree.includes('hidden'))
  assert.equal(result.metrics.reads, 2)
  assert.equal((await execute(d, args)).metrics.dispatched, 0)
  assert.equal(inputs(d).length, 1)
  assert.equal(inputs(d)[0].params.snapshotId, '1')
})

test('never reuse IDs after input and validate an expectation before proceeding', async () => {
  const d = fixture()
  assert.equal((await execute(d, { plan: 'invoke 1\ninvoke 1' })).status, 'reobserve')
  assert.equal((await execute(d, { plan: 'expect missing\nfind Increment' })).status, 'expectation-failed')
  assert.equal(inputs(d).length, 1)
})

test('fresh authorization binds the reviewed target, denial and screen drift stop dispatch', async () => {
  const d = fixture()
  await execute(d, { plan: 'invoke 2' })
  assert.equal(d.approvals.length, 1)
  assert.equal(inputs(d)[0].params.snapshotId, '2')
  d.approve = async () => false
  await assert.rejects(execute(d, { plan: 'click 5 10' }), /denied/)
  d.approve = async () => { d.tree += 'edited'; return true }
  await assert.rejects(execute(d, { plan: 'key enter' }), /changed/)
  assert.equal(inputs(d).length, 1)
})

test('keyboard respects scope, secure focus and host input preferences', async () => {
  const d = fixture()
  await execute(d, { plan: 'type ABC' })
  assert.deepEqual(inputs(d)[0].params, { appHandle: 'app', text: 'ABC' })
  d.focused = 'other'
  await assert.rejects(execute(d, { plan: 'type hi' }), /focused/)
  d.tree += '\n- [9] AXSecureTextField focused'
  await assert.rejects(execute(d, { plan: 'paste hi' }), /Secure/)
  await assert.rejects(execute(d, { mode: 'drive', plan: 'move 100 100' }), /disabled/)
  assert.equal(inputs(d).length, 1)
})

test('frame suppression survives new snapshot IDs and returns only matching rows', async () => {
  const d = fixture()
  const args = { op: 'observe', query: 'Increment', vision: true }
  const r = await execute(d, args)
  assert.ok(r.image)
  assert.equal(r.tree, '- [1] AXButton "Increment"')
  const unchanged = await execute(d, { op: 'watch', vision: true, frame: r.frame })
  assert.equal(unchanged.status, 'timeout')
  assert.equal(unchanged.tree, undefined)
  assert.equal(unchanged.image, undefined)
  d.tree += 'Changed'
  assert.equal((await execute(d, { ...args, frame: r.frame })).changed, true)
})

test('instant instructions avoid inference and map scroll signs', async () => {
  const d = fixture()
  const r = await execute(d, { op: 'task', goal: '向下滚动3行' })
  assert.equal(r.status, 'dispatched')
  assert.equal(inputs(d)[0].params.deltaLinesY, -3)
})

test('run streams before end, observes effects and stops on no progress', async () => {
  const d = fixture()
  d.plan = async function* () {
    yield output('find Increment\n')
    assert.equal(inputs(d).length, 1)
    yield finish
  }
  const args = { op: 'task', goal: 'increase', rounds: 3, until: 'Count 1' }
  assert.equal((await execute(d, args)).status, 'matched')
  d.plan = async function* () { yield output('scroll up 2\nrefresh\n') }
  assert.equal((await execute(d, { ...args, until: 'absent' })).status, 'no-progress')
  assert.equal(inputs(d).length, 2)
})

test('cancellation during waits, disconnected stream and ambiguous matches never retry', async () => {
  const d = fixture()
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 8)
  await assert.rejects(execute(d, { plan: 'wait 500\ninvoke 1' }, ctl.signal), { name: 'AbortError' })
  d.plan = async function* () { yield output('find Increment\ninvoke 1') }
  await assert.rejects(execute(d, { op: 'task', goal: 'increase' }), /disconnected/)
  d.tree += '\n- [4] AXButton "Increment"'
  await assert.rejects(execute(d, { plan: 'find Increment' }), /unambiguous/)
  assert.equal(inputs(d).length, 1)
})

test('guide returns window-relative markers and hold input keeps its duration', async () => {
  const d = fixture()
  d.windows[1].bounds = { x: -500, y: 20, width: 400, height: 200 }
  d.tree = '- [1] AXButton "Go" bounds=[-330,60,60,20]'
  const r = await execute(d, { plan: 'invoke 1', mode: 'guide' })
  assert.deepEqual(r.trace[0].marker, { x: 500, y: 250 })
  await execute(d, { plan: 'hold 150 170 600' })
  assert.equal(inputs(d)[0].params.holdMs, 600)
  await assert.rejects(execute(d, { plan: 'activate' }), /drive/)
})

test('canvas mode uses only authorized screenshots, rejects typing and text conditions', async () => {
  const d = fixture()
  const r = await execute(d, { op: 'observe', screenOnly: true })
  assert.ok(r.image)
  assert.ok(!d.calls.some(c => c.method === 'getState'))
  await assert.rejects(execute(d, { plan: 'type x', screenOnly: true }), /focus/)
  await assert.rejects(execute(d, { plan: 'click 1 1', screenOnly: true, until: 'visible' }), /AX/)
  assert.equal(inputs(d).length, 0)
})

test('cancellation after a dispatched edit never sends the queued submit or deferred planner input', async () => {
  const a = fixture()
  a.tree = '- [1] AXTextField valueWritable=true "Title" = "Old"\n- [2] AXButton "Save"'
  const ctlA = new AbortController()
  const callA = a.call
  a.call = async (method, params, signal) => {
    const result = await callA(method, params, signal)
    if (method === 'setValue') {
      a.tree = a.tree.replace('"Old"', JSON.stringify(params.value))
      ctlA.abort()
    }
    return result
  }
  await assert.rejects(execute(a, { plan: 'fill Title = New\nfind Save', until: 'Saved' }, ctlA.signal),
    { name: 'AbortError' })
  assert.deepEqual(inputs(a).map(c => c.method + ':' + c.params.elementId), ['setValue:1'])

  const b = fixture()
  const ctlB = new AbortController()
  const callB = b.call
  b.call = async (method, params, signal) => {
    const result = await callB(method, params, signal)
    if (method === 'invoke') ctlB.abort()
    return result
  }
  b.plan = async function* () { yield output('invoke 1\ninvoke 2\n'); yield finish }
  await assert.rejects(execute(b, { op: 'task', goal: 'increment twice', until: 'Count 2' }, ctlB.signal),
    { name: 'AbortError' })
  assert.deepEqual(inputs(b).map(c => c.method + ':' + c.params.elementId), ['invoke:1'])

  const c = fixture()
  const ctlC = new AbortController()
  const callC = c.call
  c.call = async (method, params, signal) => {
    const result = await callC(method, params, signal)
    if (method === 'invoke') setTimeout(() => ctlC.abort(), 5)
    return result
  }
  await assert.rejects(execute(c, { plan: 'invoke 1\nwait 500\ninvoke 2' }, ctlC.signal), { name: 'AbortError' })
  assert.deepEqual(inputs(c).map(c => c.method + ':' + c.params.elementId), ['invoke:1'])
})

test('task rounds continue across refresh without until and default to three bursts', async () => {
  const d = fixture()
  let planned = 0
  d.plan = async function* () { planned++; yield output('find Increment\nrefresh\n'); yield finish }
  const r = await execute(d, { op: 'task', goal: 'increase repeatedly', until: undefined, timeoutMs: 1 })
  assert.equal(r.metrics.rounds, 3)
  assert.equal(planned, 3)
  assert.equal(inputs(d).length, 3)
  assert.equal(r.status, 'dispatched')
  await assert.rejects(execute(d, { op: 'task', goal: 'x', until: undefined, rounds: 13 }), /rounds/)
  await assert.rejects(execute(d, { plan: 'invoke 1', rounds: 3 }), /Multiple rounds/)
  assert.equal((await execute(d, { op: 'task', goal: 'increase', until: undefined, rounds: 12, timeoutMs: 1 })).status, 'dispatched')
})

test('a planner task never treats already visible until text as completion before planning', async () => {
  const d = fixture()
  d.tree += '\nReady'
  let planned = 0
  d.plan = async function* () { planned++; yield output('done\n'); yield finish }
  const r = await execute(d, { op: 'task', goal: 'check until', until: 'Ready', timeoutMs: 1 })
  assert.equal(planned, 1)
  assert.equal(r.metrics.rounds, 1)
  assert.equal(r.status, 'matched')
  assert.equal(inputs(d).length, 0)
})

test('refresh continues when a slow transition lands instead of waiting the full receipt timeout', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "Increment"\nCount 0'
  const base = d.call
  let planned = 0
  d.call = async (method, params, signal) => {
    if (method === 'invoke') {
      setTimeout(() => { d.tree += planned === 1 ? '\nOptions' : '\nSaved' }, planned === 1 ? 40 : 20)
      return { dispatched: true }
    }
    return base(method, params, signal)
  }
  d.plan = async function* () {
    planned++
    yield output(planned === 1 ? 'find Increment\nrefresh\n' : 'find Increment\ndone\n')
    yield finish
  }
  const started = performance.now()
  const r = await execute(d, { op: 'task', goal: 'two steps', until: 'Saved', timeoutMs: 1000 })
  const elapsed = performance.now() - started
  assert.equal(r.status, 'matched')
  assert.equal(planned, 2)
  assert.ok(elapsed < 600, 'refresh waited for the full receipt timeout: ' + elapsed)
})

test('task query narrows the planner observation while execution still uses the full tree', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "Increment"\n- [2] AXButton "Other"\nCount 0'
  let seen
  d.plan = async function* (request) { seen = request.observation.tree; yield output('find Increment\ndone\n'); yield finish }
  const r = await execute(d, { op: 'task', goal: 'increase', until: 'Count 1', query: 'Increment|Count' })
  assert.match(seen, /Increment/)
  assert.doesNotMatch(seen, /Other/)
  assert.equal(r.status, 'matched')
  assert.equal(inputs(d).length, 1)
})

test('transient accessibility reads are retried without repeating input; other errors are not', async () => {
  const first = fixture()
  let failures = 1
  const base = first.call
  first.call = async (method, params, signal) => {
    if (method === 'getState' && failures-- > 0) throw new Error('NATIVE_ERROR: Accessibility read actions failed with error -25202')
    return base(method, params, signal)
  }
  const a = await execute(first, { plan: 'find Increment', until: 'Count 1' })
  assert.equal(a.status, 'matched')
  assert.equal(inputs(first).length, 1)

  const midway = fixture()
  let reads = 0
  const base2 = midway.call
  midway.call = async (method, params, signal) => {
    if (method === 'getState' && ++reads === 2) throw new Error('NATIVE_ERROR: Accessibility read actions failed with error -25202')
    return base2(method, params, signal)
  }
  const b = await execute(midway, { plan: 'find Increment', until: 'Count 1' })
  assert.equal(b.status, 'matched')
  assert.equal(inputs(midway).length, 1)
  assert.equal(reads, 3)

  const fatal = fixture()
  let fatalReads = 0
  const base3 = fatal.call
  fatal.call = async (method, params, signal) => {
    if (method === 'getState') { fatalReads++; throw new Error('Unexpected observation target') }
    return base3(method, params, signal)
  }
  await assert.rejects(execute(fatal, { plan: 'find Increment', until: 'Count 1' }), /Unexpected observation target/)
  assert.equal(fatalReads, 1)
})

test('the first merged read retries transient accessibility failures and keeps other errors', async () => {
  let reads = 0
  const calls = []
  const target = await connect({ op: 'observe', app: 'Demo', read: { maxElements: 1200 } }, async (method, params) => {
    calls.push(method)
    if (method === 'getCapabilities') return caps
    if (method === 'getApp') return { appHandle: 'app' }
    if (method === 'listWindows') return [{ windowId: 'main', isOnScreen: true }]
    if (method === 'getState') {
      if (++reads === 1) throw new Error('NATIVE_ERROR: Accessibility read actions failed with error -25202')
      return { appHandle: 'app', windowId: 'main', tree: 'ok', snapshotId: '1' }
    }
    throw new Error('unexpected ' + method)
  })
  assert.equal(target.first.tree, 'ok')
  assert.equal(reads, 2)
  assert.deepEqual(calls, ['getCapabilities', 'getApp', 'listWindows', 'getState', 'getState'])
  let fatal = 0
  await assert.rejects(connect({ op: 'observe', app: 'Demo', read: {} }, async method => {
    if (method === 'getCapabilities') return caps
    if (method === 'getApp') return { appHandle: 'app' }
    if (method === 'listWindows') return [{ windowId: 'main', isOnScreen: true }]
    if (method === 'getState') { fatal++; throw new Error('Application not found') }
  }), /Application not found/)
  assert.equal(fatal, 1)
})

test('a truncated tree is reread once with a larger bound before exact-title work', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "Increment"\nCount 0'
  const base = d.call
  const bounds = []
  d.call = async (method, params, signal) => {
    if (method === 'getState') {
      bounds.push(params.maxElements)
      const state = await base(method, params, signal)
      return params.maxElements === 1200 ? { ...state, truncated: true } : state
    }
    return base(method, params, signal)
  }
  const r = await execute(d, { op: 'observe', until: undefined })
  assert.deepEqual(bounds, [1200, 4000])
  assert.equal(r.incomplete, false)
  assert.match(r.tree, /Count 0/)
})

const sheet = (address, filler = '') => [
  '- AXTable focused "Sheet Sample"',
  '  - [8] AXTextField' + (address === 'C4' ? ' focused' : '') + ' valueWritable=true "C4" value=""',
  '  - [9] AXTextField' + (address === 'D5' ? ' focused' : '') + ' valueWritable=true "D5" = "activeCell=C4"',
  filler,
  '- AXGroup expanded=false "Name Box"',
  '  - [12] AXComboBox expanded=false valueWritable=true selectionWritable=true "' + address + '" = "' + address + '" selection=[0,0]',
].join('\n')

test('the Calc address survives tree compaction but is omitted from filtered observations', async () => {
  const d = fixture()
  d.tree = sheet('D5', 'x'.repeat(12500))
  const result = await execute(d, { op: 'observe' })
  assert.ok(result.incomplete && !result.tree.includes('Name Box'))
  assert.equal(result.activeCell, 'D5')
  assert.equal(result.gridFocused, true)
  assert.equal((await execute(d, { op: 'observe', query: 'C4' })).activeCell, undefined)
})

test('a cell click landing on the wrong address interrupts a burst before typing', async () => {
  const d = fixture()
  d.tree = sheet('D5')
  const result = await execute(d, { plan: 'click 8\ntype =3*4\nkey return' })
  assert.equal(result.status, 'selection-mismatch')
  assert.equal(result.activeCell, 'D5')
  assert.deepEqual(inputs(d).map(i => i.method), ['click'])
  d.tree = sheet('C4')
  await execute(d, { plan: 'click 8\ntype =3*4' })
  assert.deepEqual(inputs(d).map(i => i.method), ['click', 'click', 'typeText'])
})

test('address checks reject unrelated cell text, duplicate name boxes, ranges and missing evidence', async () => {
  for (const tree of [sheet('D5'), sheet('C4') + '\n' + sheet('C4'), sheet('C4:D5'), sheet('C4').split('Name Box')[0],
    sheet('C4').replace('AXTable focused', 'AXTable'), sheet('C4').replace('AXTextField focused', 'AXTextField'),
    sheet('C4').replace('AXTextField focused', 'AXTextField').replace('[9] AXTextField', '[9] AXTextField focused'),
    sheet('C4').replace('= "C4"', '= "D5"'), sheet('C4') + '\n- [44] AXSecureTextField focused']) {
    const d = fixture()
    d.tree = tree
    const result = await execute(d, { plan: 'expect activeCell=C4\ntype =3*4' })
    assert.equal(result.status, 'expectation-failed')
    assert.deepEqual(inputs(d), [])
  }
  const d = fixture()
  d.tree = sheet('C4').replace('Name Box', '名称框')
  await execute(d, { plan: 'expect activeCell=C4\ntype =3*4' })
  assert.deepEqual(inputs(d).map(i => i.method), ['typeText'])
})

test('a filtered sheet preserves loss of focus without revealing the selected address', async () => {
  const d = fixture()
  d.tree = sheet('D5').replace('AXTable focused', 'AXTable').replace('AXTextField focused', 'AXTextField')
  const filtered = await execute(d, { op: 'observe', query: 'AXTable' })
  assert.equal(filtered.gridFocused, false)
  assert.equal(filtered.activeCell, undefined)
  assert.ok(!filtered.tree.includes('D5'))
  for (const plan of ['type =A1', 'paste-json "value"']) {
    await assert.rejects(execute(d, { plan }), /No focused grid/)
  }
  const inactive = d.tree
  d.tree = sheet('D5').replace('AXTable focused', 'AXTable')
  await assert.rejects(execute(d, { plan: 'type =A1' }), /No focused grid/)
  assert.deepEqual(inputs(d), [])
  d.tree = inactive + '\n- [14] AXTextArea focused valueWritable=true "Formula"'
  await execute(d, { plan: 'type =A1' })
  assert.deepEqual(inputs(d).map(i => i.method), ['typeText'])
})

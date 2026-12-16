import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, output } from './fixture.js'
import { run } from '../src/run.js'

const task = { op: 'task', goal: 'Edit the draft', rounds: 3 }
const execute = (d, args) => run({ op: 'act', app: 'Mock', mode: 'background', timeoutMs: 1,
  until: 'Saved', ...args }, d, new AbortController().signal)

function form({ saved = true } = {}) {
  const d = fixture()
  d.tree = '- [1] AXTextField valueWritable=true "Title" = "Old"\n- [2] AXCheckBox "Notes" = "0"\n- [3] AXButton "Save"'
  const call = d.call
  d.sent = []
  d.call = async (method, params, signal) => {
    if (method === 'setValue' || method === 'invoke') {
      d.sent.push(params)
      if (params.elementId === '1') d.tree = d.tree.replace('"Old"', JSON.stringify(params.value))
        .replace('[2]', '[7]').replace('[3]', '[8]')
      if (params.elementId === '7') d.tree = d.tree.replace('"0"', '"1"')
      if (params.elementId === '8') d.tree += saved ? '\nSaved' : '\nCheck the fields and try again'
    }
    return call(method, params, signal)
  }
  return d
}

test('focused search readback rejects quoted, appended or unfocused values before later input', async () => {
  const field = (value, focus) => '- [4] AXTextArea ' + focus + ' valueWritable=true = ' + JSON.stringify(value)
  for (const [value, focused, good] of [['Blue', true, true], ['\u200b\n\nBlue\u200b\n', true, true],
    ['"Blue"', true, false], ['\u200b\n\n"Blue"\u200b\n', true, false], ['OldBlue', true, false],
    ['Blue ', true, false], ['Blue', false, false]]) {
    const d = fixture()
    d.tree = field('', 'focused')
    const call = d.call
    d.call = (method, params, signal) => {
      if (method === 'setValue') {
        assert.equal(params.value, 'Blue')
        d.tree = field(value, focused ? 'focused' : '') + '\n- [9] AXStaticText = "Blue"'
      }
      return call(method, params, signal)
    }
    const result = await execute(d, { plan: 'set-json 4 "Blue"\nkey left', until: undefined })
    assert.equal(result.status, good ? 'dispatched' : 'value-mismatch')
    assert.equal(d.calls.some(c => c.method === 'pressKey'), good)
  }
})

test('named edits read back each value, skip satisfied checks and use fresh snapshot IDs', async () => {
  const d = form()
  const r = await execute(d, { plan: 'uncheck Notes\nfill Title = Gold = 4\ncheck Notes\nfind Save' })
  assert.equal(r.status, 'matched')
  assert.equal(r.trace[0].skipped, true)
  assert.equal(d.sent[0].value, 'Gold = 4')
  assert.deepEqual(d.sent.map(s => s.elementId), ['1', '7', '8'])
  assert.deepEqual(d.sent.map(s => s.snapshotId), ['1', '2', '3'])
})

test('one streamed burst can resolve the same unique labels under new IDs and check actual values', async () => {
  const d = form()
  d.plan = async function* () { yield output('set [1] River\nclick 2\ninvoke 3\ndone\n') }
  const r = await execute(d, task)
  assert.equal(r.status, 'matched')
  assert.equal(r.metrics.rounds, 1)
  assert.deepEqual(d.sent.map(s => s.elementId), ['1', '7', '8'])
})

test('missing write, ambiguous labels, duplicate ID and incomplete trees cannot trigger a submission', async () => {
  const d = fixture()
  d.tree = '- [1] AXCheckBox "Notes" = "0"\n- [2] AXButton "Save"'
  const r = await execute(d, { plan: 'check Notes\nfind Save' })
  assert.equal(r.status, 'value-mismatch')
  assert.equal(r.metrics.dispatched, 1)
  for (const extra of ['- [4] AXTextField valueWritable=true "Title"', '- [2] AXButton "More"', '']) {
    const f = form()
    f.tree += '\n' + extra
    if (!extra) {
      const call = f.call
      f.call = async (...args) => args[0] === 'getState' ? { ...await call(...args), truncated: true } : call(...args)
    }
    await assert.rejects(execute(f, { plan: 'fill Title = Hello' }), /one named/)
    assert.equal(f.sent.length, 0)
  }
})

test('changed labels cause replanning and a changed intermediate frame skips polling', async () => {
  const d = form()
  const call = d.call
  d.call = async (...args) => {
    const result = await call(...args)
    if (args[0] === 'setValue') d.tree = d.tree.replace('Save', 'Close')
    return result
  }
  let n = 0
  d.plan = async function* () {
    if (++n === 1) yield output('set 1 Blue\ninvoke 3\n')
    else {
      assert.equal(d.calls.filter(c => c.method === 'getState').length, 2)
      yield output('done\n')
    }
  }
  assert.equal((await execute(d, task)).status, 'unverified')
  assert.equal(d.sent.length, 1)
  assert.equal(n, 2)
})

test('find prefers a single exact title among overlapping controls, never a tie or unknown role', async () => {
  for (const reverse of [true, false]) {
    const d = fixture()
    const controls = ['- [2] AXButton "Open copy"', '- [3] AXButton "Open"']
    d.tree = (reverse ? controls.reverse() : controls).join('\n')
    await execute(d, { plan: 'find Open', until: undefined })
    assert.equal(d.calls.find(c => c.method === 'invoke').params.elementId, '3')
    d.tree += '\n- [4] AXButton "OPEN"'
    await assert.rejects(execute(d, { plan: 'find Open' }), /unambiguous/)
    d.tree = '- [1] AXMenuItem "Open"\n- [2] AXButton "Open"'
    await assert.rejects(execute(d, { plan: 'find Open' }), /unambiguous/)
  }
})

test('confused label plus ID syntax cannot silently write the label and submit', async () => {
  const d = form()
  await assert.rejects(execute(d, { plan: 'set [1] Title = Blue\nfind Save' }), /Field label repeated/)
  assert.equal(d.sent.length, 0)
  await execute(d, { plan: 'fill Title = Title = Blue\nfind Save' })
  assert.equal(d.sent[0].value, 'Title = Blue')
})

test('nested static text does not shadow a button and large trees keep late controls', async () => {
  const d = fixture()
  d.tree = '    - [9] AXGroup expanded=false\n'.repeat(420).replaceAll('[9] ', '') +
    '- [1] AXButton expanded=false "Open"\n  - [5] AXStaticText expanded=false = "Open" selection=[0,0]'
  const result = await execute(d, { plan: 'find Open', until: undefined })
  assert.equal(result.compact, true)
  assert.ok(result.tree.includes('[1] AXButton "Open"'))
  assert.equal(result.metrics.dispatched, 1)
})

test('multiline paste is literal data, requires approval and cannot inject command lines', async () => {
  const d = fixture()
  const text = 'row\ninvoke 1\nx\ty'
  await execute(d, { plan: 'paste-json ' + JSON.stringify(text), until: undefined })
  assert.equal(d.approvals.length, 1)
  assert.equal(d.calls.find(c => c.method === 'paste').params.text, text)
  assert.ok(!d.calls.find(c => c.method === 'invoke'))
  await assert.rejects(execute(d, { plan: 'paste-json ["x"]' }), /Invalid/)
})

test('an echo in a filled text field does not short-circuit a later save', async () => {
  const d = form()
  const r = await execute(d, { plan: 'fill Title = Blue\nfind Save', until: 'Blue' })
  assert.match(r.tree, /Saved/)
  assert.equal(d.sent.length, 2)
})

test('fixed form batches can rebind independent edits and submit once', async () => {
  const d = form()
  const r = await execute(d, { plan: 'set 1 Gold\ninvoke 3' })
  assert.equal(r.status, 'matched')
  assert.deepEqual(d.sent.map(s => s.elementId), ['1', '8'])
})

test('line edits preserve untouched paragraphs, require full selection and verify before saving', async () => {
  const paragraphs = (lines, selected) => lines.map((s, i) =>
    '- [' + i + '] AXTextArea ' + (selected ? 'selected ' : '') + 'valueWritable=true = "' + s +
    '" selection=' + (selected ? '[0,' + s.length + '] selectedText="' + s + '"' : 'unavailable')).join('\n')
  const plan = 'replace-lines [["Tail","New"],["Middle","Edited"]]\nkey cmd+s'
  for (const bad of [true, false]) {
    const d = fixture()
    d.tree = paragraphs(['Title', 'Middle', 'Tail'], true)
    const call = d.call
    d.call = (...args) => {
      if (args[0] === 'paste') {
        assert.equal(args[1].text, 'Title\nEdited\nNew')
        if (!bad) d.tree = paragraphs(args[1].text.split('\n'), false)
      }
      return call(...args)
    }
    const result = await execute(d, { plan, until: undefined })
    assert.equal(result.status, bad ? 'value-mismatch' : 'dispatched')
    assert.equal(d.calls.some(c => c.method === 'pressKey'), !bad)
  }
  const d = fixture()
  d.tree = paragraphs(['Title', 'Middle', 'Tail'], false)
  await assert.rejects(execute(d, { plan }), /Select all/)
  d.tree = paragraphs(['Middle', 'Middle', 'Tail'], true)
  await assert.rejects(execute(d, { plan }), /exactly once/)
  assert.ok(!d.calls.some(c => c.method === 'paste'))
})

test('checkbox assertions use exact unique labels and fresh state while queries accept alternatives', async () => {
  const d = form()
  const r = await execute(d, { plan: 'expect Notes = 0\nexpect Title', query: 'Notes | Title', until: undefined })
  assert.equal(r.status, 'matched')
  assert.equal(r.metrics.reads, 1)
  assert.match(r.tree, /Notes/)
  assert.match(r.tree, /Title/)
  assert.doesNotMatch(r.tree, /Save/)
  d.tree += '\n- [9] AXStaticText "Notes = 1"'
  assert.equal((await execute(d, { plan: 'expect Notes = 1' })).status, 'expectation-failed')
})

test('a complete spoken or typed edit needs one tool call and no planner request', async () => {
  for (const tail of ['，然后点击保存。', '然后保存']) {
    const d = form()
    d.tree = d.tree.replace('Title', '名称').replace('Save', '保存')
    const r = await execute(d, { ...task, goal: '把名称改为松树' + tail })
    assert.equal(d.approvals.length, 1)
    assert.equal(r.status, 'matched')
    assert.equal(r.metrics.localForm, 1)
    assert.deepEqual(d.sent.map(s => s.elementId), ['1', '8'])
    assert.equal(d.sent[0].value, '松树')
    assert.match(r.tree, /Saved/)
  }
})

test('preflight rejects lookalike save buttons before editing, and echoes are not receipts', async () => {
  const d = form()
  d.tree = d.tree.replace('Save', '保存并发布')
  await assert.rejects(execute(d, { ...task, goal: '把Title改为New，然后保存' }), /exact save/)
  assert.equal(d.sent.length, 0)
  const r = await execute(form(), { plan: 'fill Title = Gold\nfind Save', until: 'Gold' })
  assert.equal(r.status, 'unverified')
})

test('exact labels win among lookalike buttons and fields; duplicate exact saves stay ambiguous', async () => {
  for (const [exact, lookalike] of [['Save', 'Save and publish'], ['Record', 'Record copy']]) {
    for (const reverse of [false, true]) {
      const d = fixture()
      const names = [exact, lookalike]
      if (reverse) names.reverse()
      d.tree = names.map((name, i) => `- [${i + 1}] AXButton "${name}"`).join('\n')
      await execute(d, { plan: 'find ' + exact, until: undefined })
      const invoked = d.calls.filter(c => c.method === 'invoke')
      assert.equal(invoked.length, 1)
      assert.equal(invoked[0].params.elementId, String(names.indexOf(exact) + 1))
    }
  }
  const fields = fixture()
  fields.tree = '- [1] AXTextField valueWritable=true "Title" = "Old"\n' +
    '- [2] AXTextField valueWritable=true "Title suffix" = ""\n- [3] AXCheckBox "Notes" = "0"\n- [4] AXCheckBox "Notes copy" = "0"'
  await execute(fields, { plan: 'fill Title = Gold', until: undefined })
  assert.equal(fields.calls.find(c => c.method === 'setValue').params.elementId, '1')
  await execute(fields, { plan: 'check Notes', until: undefined })
  assert.equal(fields.calls.find(c => c.method === 'invoke').params.elementId, '3')
  for (const plan of ['fill Title = x', 'uncheck Notes']) {
    const only = fixture()
    only.tree = '- [1] AXTextField valueWritable=true "Title suffix" = ""\n- [2] AXCheckBox "Notes copy" = "0"'
    await assert.rejects(execute(only, { plan, until: undefined }), /one named/)
    assert.ok(!only.calls.some(c => ['setValue', 'invoke'].includes(c.method)))
  }
  const chinese = fixture()
  chinese.tree = '- [1] AXTextField valueWritable=true "名称" = "旧"\n- [2] AXButton "保存并发布"\n- [3] AXButton "保存"'
  const call = chinese.call
  chinese.sent = []
  chinese.call = async (method, params, signal) => {
    if (method === 'setValue' || method === 'invoke') {
      chinese.sent.push(params.elementId)
      if (params.elementId === '1') chinese.tree = chinese.tree.replace('"旧"', JSON.stringify(params.value))
      if (params.elementId === '3') chinese.tree += '\nSaved'
      if (params.elementId === '2') chinese.tree += '\nPublished'
    }
    return call(method, params, signal)
  }
  const local = await execute(chinese, { ...task, goal: '把名称改为松树，然后保存' })
  assert.equal(local.status, 'matched')
  assert.deepEqual(chinese.sent, ['1', '3'])
  const duplicate = fixture()
  duplicate.tree = '- [1] AXTextField valueWritable=true "名称" = "旧"\n- [2] AXButton "保存"\n- [3] AXButton "保存"'
  await assert.rejects(execute(duplicate, { ...task, goal: '把名称改为松树，然后保存' }), /exact save/)
  assert.ok(!duplicate.calls.some(c => ['setValue', 'invoke'].includes(c.method)))
})

test('recycled or moved planner IDs rebind only to the same control and refuse changed state', async () => {
  for (const variant of ['moved', 'removed', 'changed']) {
    const d = fixture()
    d.tree = '- [1] AXTextField valueWritable=true "Title" = "Old"\n- [2] AXCheckBox "Notes" = "0"\n- [3] AXButton "Delete"'
    const call = d.call
    d.sent = []
    d.call = async (method, params, signal) => {
      if (method === 'setValue') {
        d.sent.push({ method, elementId: params.elementId, snapshotId: params.snapshotId })
        d.tree = '- [1] AXTextField valueWritable=true "Title" = "New"\n' +
          (variant === 'moved' ? '- [2] AXButton "Delete"\n- [7] AXCheckBox "Notes" = "0"'
            : variant === 'removed' ? '- [2] AXButton "Delete"'
              : '- [2] AXCheckBox "Notes" = "1"')
      }
      if (method === 'invoke') {
        d.sent.push({ method, elementId: params.elementId, snapshotId: params.snapshotId })
        d.tree = d.tree.replace('"Notes" = "0"', '"Notes" = "1"') + '\nDone'
      }
      return call(method, params, signal)
    }
    d.plan = async function* () { yield output('set 1 New\nclick 2\ndone\n'); yield finish }
    const r = await execute(d, { ...task, goal: 'Edit the draft', rounds: 1, until: 'Done' })
    if (variant === 'moved') {
      assert.equal(r.status, 'matched')
      assert.deepEqual(d.sent, [
        { method: 'setValue', elementId: '1', snapshotId: '1' },
        { method: 'invoke', elementId: '7', snapshotId: '2' },
      ])
    } else {
      assert.equal(r.status, 'unverified')
      assert.deepEqual(d.sent, [{ method: 'setValue', elementId: '1', snapshotId: '1' }])
    }
  }
})

test('a later numeric set rebinds to the moved writable field and verifies before saving', async () => {
  const d = fixture()
  d.tree = '- [1] AXCheckBox "Notes" = "0"\n- [2] AXTextField valueWritable=true "Title" = "Old"\n- [5] AXButton "Save"'
  const call = d.call
  d.sent = []
  d.call = async (method, params, signal) => {
    if (method === 'invoke') {
      d.sent.push(params.elementId)
      if (params.elementId === '1') d.tree = '- [4] AXCheckBox "Notes" = "1"\n- [7] AXTextField valueWritable=true "Title" = "Old"\n- [8] AXButton "Save"'
      if (params.elementId === '8') d.tree += '\nSaved'
    }
    if (method === 'setValue') {
      d.sent.push(params.elementId)
      d.tree = d.tree.replace('"Old"', JSON.stringify(params.value))
    }
    return call(method, params, signal)
  }
  d.plan = async function* () { yield output('click 1\nset 2 Gold\ninvoke 5\ndone\n'); yield finish }
  const r = await execute(d, { ...task, goal: 'Edit the draft', rounds: 1 })
  assert.equal(r.status, 'matched')
  assert.deepEqual(d.sent, ['1', '7', '8'])
})

test('failed or unacknowledged saves are not reported matched and are never retried', async () => {
  const failed = form({ saved: false })
  const r = await execute(failed, { plan: 'fill Title = Gold\nfind Save' })
  assert.equal(r.status, 'unverified')
  assert.deepEqual(failed.sent.map(s => s.elementId), ['1', '8'])
  assert.equal(failed.calls.filter(c => c.method === 'invoke').length, 1)
  assert.match(r.tree, /Check the fields and try again/)

  const unacked = form()
  const call = unacked.call
  unacked.attempts = 0
  unacked.call = async (method, params, signal) => {
    if (method === 'invoke') {
      unacked.attempts++
      return { dispatched: false }
    }
    return call(method, params, signal)
  }
  await assert.rejects(execute(unacked, { plan: 'fill Title = Gold\nfind Save' }), /not dispatched/)
  assert.equal(unacked.attempts, 1)
  assert.deepEqual(unacked.sent.map(s => s.elementId), ['1'])
})

test('local-form submissions reject an echoed value as receipt and stop queued steps after success', async () => {
  const echoed = form({ saved: false })
  echoed.tree = echoed.tree.replace('Title', '名称').replace('Save', '保存')
  const failed = await execute(echoed, { ...task, goal: '把名称改为松树，然后保存', until: '松树' })
  assert.equal(failed.status, 'unverified')
  assert.deepEqual(echoed.sent.map(s => s.elementId), ['1', '8'])

  const trailing = form()
  const sent = await execute(trailing, { plan: 'fill Title = Gold\nfind Save\nfind Notes', until: 'Saved' })
  assert.equal(sent.status, 'matched')
  assert.deepEqual(trailing.sent.map(s => s.elementId), ['1', '8'])
})

test('field echoes are not receipts when a submission plan ends in done, wait or refresh', async () => {
  for (const tail of ['', '\ndone', '\nwait 1', '\nrefresh']) {
    const d = form({ saved: false })
    const r = await execute(d, { plan: 'fill Title = Gold\nfind Save' + tail, until: 'Gold' })
    assert.equal(r.status, 'unverified', JSON.stringify(tail))
    assert.deepEqual(d.sent.map(s => s.elementId), ['1', '8'], JSON.stringify(tail))
    assert.match(r.tree, /Check the fields and try again/)
  }
})

test('a failed save after replace-lines is not matched by the replaced textarea text', async () => {
  const paragraphs = (lines, selected) => lines.map((s, i) =>
    '- [' + i + '] AXTextArea ' + (selected ? 'selected ' : '') + 'valueWritable=true = "' + s +
    '" selection=' + (selected ? '[0,' + s.length + '] selectedText="' + s + '"' : 'unavailable')).join('\n')
  const d = fixture()
  d.tree = paragraphs(['Old', 'Other'], true)
  const call = d.call
  const sent = []
  d.call = async (method, params, signal) => {
    if (method === 'paste') { sent.push('paste'); d.tree = paragraphs(params.text.split('\n'), false) }
    if (method === 'pressKey') { sent.push('pressKey ' + params.key); d.tree += '\nSave failed' }
    return call(method, params, signal)
  }
  const r = await execute(d, { plan: 'replace-lines [["Old","New"]]\nkey cmd+s', until: 'New' })
  assert.equal(r.status, 'unverified')
  assert.deepEqual(sent, ['paste', 'pressKey s'])
  assert.match(r.tree, /Save failed/)
})

test('a task planner edit and failed save is not matched by an echoed field value', async () => {
  const d = form({ saved: false })
  d.plan = async function* () { yield output('fill Title = Gold\nfind Save\ndone\n'); yield finish }
  const r = await execute(d, { ...task, goal: 'Edit the draft', until: 'Gold', rounds: 1 })
  assert.equal(r.status, 'unverified')
  assert.deepEqual(d.sent.map(s => s.elementId), ['1', '8'])
  assert.match(r.tree, /Check the fields and try again/)
  assert.doesNotMatch(r.tree, /Saved/)
})

test('a task planner does not treat pre-existing field text as an already satisfied receipt', async () => {
  const d = form()
  d.tree = d.tree.replace('"Old"', '"Gold"')
  let planned = 0
  d.plan = async function* () { planned++; yield output('done\n'); yield finish }
  const r = await execute(d, { ...task, goal: 'Edit the draft', until: 'Gold', rounds: 1 })
  assert.equal(r.status, 'unverified')
  assert.ok(planned >= 1)
  assert.deepEqual(d.sent, [])
})

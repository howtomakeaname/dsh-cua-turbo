import test from 'node:test'
import assert from 'node:assert/strict'
import { compile } from '../src/workflow.js'
import { run } from '../src/run.js'
import { fixture } from './fixture.js'

const request = { op: 'apply', app: 'Fixture', mode: 'background' }

test('compile a label workflow without changing user data or allowing extra instructions', () => {
  const r = compile({ ...request, menu: 'Alpha', path: ['Edit'], fields: [['Name', 'a = b']],
    enable: ['A'], disable: ['B'], submit: 'Save' })
  assert.equal(r.plan, 'menu Alpha\nfind Edit\nfill Name = a = b\ncheck A\nuncheck B\nsubmit Save')
  const doc = compile({ ...request, replacements: [['A', 'B']] })
  assert.equal(doc.plan, 'key cmd+a\nreplace-lines [["A","B"]]\nkey cmd+s')
  for (const item of [{ menu: 'x\nkey cmd+s' }, { fields: [['X', 'y\ninvoke 3']] },
    { plan: 'key cmd+a' }, { enable: ['A'], disable: ['A'] }, { path: 'bad' },
    { replacements: [['one', 'two']], submit: 'Save' }]) {
    assert.throws(() => compile({ ...request, ...item }))
  }
})

test('a path ending on the submit button dispatches one input, without dropping intervening edits', async () => {
  const d = fixture()
  const args = compile({ ...request, path: ['Increment'], submit: 'Increment' })
  assert.equal(args.plan, 'submit Increment')
  const result = await run(args, d, new AbortController().signal)
  assert.equal(result.metrics.dispatched, 1)
  assert.match(d.tree, /Count 1/)
  assert.equal(compile({ ...request, path: ['Edit'], fields: [['Name', 'new']], submit: 'Edit' }).plan,
    'find Edit\nfill Name = new\nsubmit Edit')
})

test('the popup, a dynamic menu and its dialog use only current observations', async () => {
  const d = fixture()
  d.tree = '- [1] AXRow "Alpha"\n- [2] AXPopUpButton "Alpha actions"'
  const call = d.call
  d.call = async (method, params, signal) => {
    if (method === 'invoke') {
      d.tree = { 2: '- [8] AXMenuItem "Edit"', 8: '- [6] AXTextField valueWritable=true "Name" = "Alpha"\n- [7] AXButton "Save"', 7: 'Updated' }[params.elementId]
    }
    if (method === 'setValue') d.tree = d.tree.replace('Alpha', params.value)
    return call(method, params, signal)
  }
  const result = await run(compile({ ...request, menu: 'Alpha', path: ['Edit'], fields: [['Name', 'Beta']],
    submit: 'Save', until: 'Updated' }), d, new AbortController().signal)
  assert.equal(result.status, 'matched')
  assert.equal(result.metrics.dispatched, 4)
  assert.deepEqual(d.calls.filter(c => c.params.snapshotId).map(c => c.params.snapshotId), ['1', '2', '3', '4'])
})

test('apply submit prefers the exact button title over a lookalike', async () => {
  for (const [exact, lookalike] of [['Save', 'Save and publish'], ['Record', 'Record copy']]) {
    const d = fixture()
    const names = [lookalike, exact]
    d.tree = names.map((name, i) => `- [${i + 1}] AXButton "${name}"`).join('\n')
    const call = d.call
    const invoked = []
    const receipt = exact === 'Save' ? 'Saved' : 'Recorded'
    d.call = async (method, params, signal) => {
      if (method === 'invoke') {
        invoked.push(params.elementId)
        d.tree += '\n' + receipt
      }
      return call(method, params, signal)
    }
    const result = await run(compile({ ...request, timeoutMs: 1, submit: exact, until: receipt }),
      d, new AbortController().signal)
    assert.equal(result.status, 'matched')
    assert.deepEqual(invoked, ['2'])
  }
})

test('an apply submission with an echoed field value requires an independent receipt', async () => {
  const d = fixture()
  d.tree = '- [1] AXTextField valueWritable=true "Name" = "Old"\n- [2] AXButton "Save"'
  const call = d.call
  const sent = []
  d.call = async (method, params, signal) => {
    if (method === 'setValue') {
      sent.push(params.elementId)
      d.tree = d.tree.replace('"Old"', JSON.stringify(params.value))
    }
    if (method === 'invoke') {
      sent.push(params.elementId)
      d.tree += '\nCheck the fields and try again'
    }
    return call(method, params, signal)
  }
  const result = await run(compile({ ...request, timeoutMs: 1, fields: [['Name', 'Gold']],
    submit: 'Save', until: 'Gold' }), d, new AbortController().signal)
  assert.equal(result.status, 'unverified')
  assert.equal(result.metrics.dispatched, 2)
  assert.deepEqual(sent, ['1', '2'])
})

test('document replacement accepts an independent receipt and still rejects field echoes', async () => {
  assert.equal(compile({ ...request, replacements: [['A', 'B']], until: 'Saved' }).until, 'Saved')
  const paragraphs = (lines, selected) => lines.map((s, i) =>
    '- [' + i + '] AXTextArea ' + (selected ? 'selected ' : '') + 'valueWritable=true = "' + s +
    '" selection=' + (selected ? '[0,' + s.length + '] selectedText="' + s + '"' : 'unavailable')).join('\n')
  for (const saved of [true, false]) {
    const d = fixture()
    d.tree = paragraphs(['Old', 'Other'], true)
    const call = d.call
    d.call = async (method, params, signal) => {
      if (method === 'paste') d.tree = paragraphs(params.text.split('\n'), false)
      if (method === 'pressKey') d.tree += saved ? '\nSaved' : '\nSave failed'
      return call(method, params, signal)
    }
    const result = await run(compile({ ...request, replacements: [['Old', 'New']], until: saved ? 'Saved' : 'New', timeoutMs: 2 }),
      d, new AbortController().signal)
    assert.equal(result.status, saved ? 'matched' : 'unverified')
  }
})

test('a full document pair is positional, with exact selected text and a verified single save', async () => {
  const initial = ['Team', 'Pending', 'Pending']
  const next = ['Team', 'Ready', 'key cmd+q']
  const args = compile({ ...request, replacements: [[initial.join('\r\n'), next.join('\n')]] })
  assert.equal(args.plan.split('\n').length, 3)
  const paragraphs = (lines, selected) => lines.map((s, i) =>
    '- [' + i + '] AXTextArea ' + (selected ? 'selected ' : '') + 'valueWritable=true = "' + s +
    '" selection=' + (selected ? '[0,' + s.length + '] selectedText="' + s + '"' : 'unavailable')).join('\n')
  for (const scenario of ['changed', 'reordered', 'extra', 'partial', 'ignored', 'accepted']) {
    const d = fixture(), call = d.call
    const lines = scenario === 'changed' ? ['Team', 'Modified', 'Pending'] :
      scenario === 'reordered' ? initial.toReversed() : scenario === 'extra' ? [...initial, 'Other'] : initial
    d.tree = paragraphs(lines, false)
    const inputs = []
    d.call = async (method, params, signal) => {
      if (method === 'pressKey') {
        inputs.push(params.key)
        if (params.key === 'a') d.tree = paragraphs(lines, scenario !== 'partial')
      }
      if (method === 'paste') {
        assert.equal(params.text, next.join('\n'))
        inputs.push('paste')
        if (scenario !== 'ignored') d.tree = paragraphs(next, false)
      }
      return call(method, params, signal)
    }
    const result = run(args, d, new AbortController().signal)
    if (scenario === 'accepted') {
      assert.deepEqual((await result).paragraphs, next)
      assert.deepEqual(inputs, ['a', 'paste', 's'])
    } else if (scenario === 'ignored') {
      assert.equal((await result).status, 'value-mismatch')
      assert.deepEqual(inputs, ['a', 'paste'])
    } else {
      await assert.rejects(result, /exact selected|Select all/)
      assert.deepEqual(inputs, ['a'])
    }
  }
  for (const replacements of [[['A\nB', 'C\nD\nE']], [['A\nB', 'C']], [['A\nB', 'C\nD'], ['E', 'F']]]) {
    assert.throws(() => compile({ ...request, replacements }))
  }
})

test('clipboard preflight recovery types a verified selection once and saves only exact text', async () => {
  for (const scenario of ['ready', 'selected', 'changed', 'timeout', 'partial', 'unsupported', 'cancel', 'ignored']) {
    const d = fixture()
    const controller = new AbortController()
    const tree = s => '- [1] AXTextArea focused valueWritable=true = ' + JSON.stringify(s) +
      ' selection=[0,' + s.length + '] selectedText=' + JSON.stringify(s)
    d.tree = tree('Title\nOld\nBottom')
    if (scenario === 'unsupported') d.caps.methods = d.caps.methods.filter(x => x !== 'typeText')
    const forward = d.call, attempts = []
    d.call = async (method, params, signal) => {
      if (method === 'pressKey') attempts.push(params.key)
      if (method === 'paste') {
        attempts.push('paste')
        if (scenario === 'timeout') throw new Error('Timeout')
        if (scenario === 'partial') throw new Error('CLIPBOARD_UNAVAILABLE: clipboard restore failed')
        if (scenario === 'changed') d.tree = tree('Title\nConcurrent\nBottom')
        if (scenario === 'cancel') controller.abort()
        throw new Error('ToolCallError: CLIPBOARD_UNAVAILABLE: Existing clipboard formats could not be preserved')
      }
      if (method === 'typeText') {
        attempts.push('type')
        assert.equal(params.text, 'Title\nNew\nBottom')
        assert.ok(!params.useSystemInput)
        if (scenario !== 'ignored') d.tree = tree(params.text)
      }
      return forward(method, params, signal)
    }
    const args = scenario === 'selected'
      ? { ...request, op:'act', plan:'key cmd+a\npaste-json "Title\\nNew\\nBottom"\nkey cmd+s' }
      : compile({ ...request, replacements: [['Old','New']] })
    const result = run(args, d, controller.signal)
    if (scenario === 'ready' || scenario === 'selected') {
      const r = await result
      assert.equal(r.saveReadback, 'unchanged-after-shortcut')
      assert.equal(r.metrics.dispatched, 3)
      assert.equal(r.trace[1].op, 'type')
      assert.deepEqual(attempts, ['a', 'paste', 'type', 's'])
    } else if (scenario === 'ignored') {
      const mismatch = await result
      assert.equal(mismatch.status, 'value-mismatch')
      assert.equal(mismatch.editReadback, 'unconfirmed-after-typing')
      assert.deepEqual(attempts, ['a', 'paste', 'type'])
    } else {
      await assert.rejects(result)
      assert.deepEqual(attempts, ['a', 'paste'])
    }
  }
})

test('ordinary paste does not change input method on a clipboard error', async () => {
  const d = fixture()
  const forward = d.call
  d.call = async (method, params, signal) => {
    if (method === 'paste') throw new Error('CLIPBOARD_UNAVAILABLE: Existing clipboard formats could not be preserved')
    return forward(method, params, signal)
  }
  const plan = { op:'act', app:'Fixture', mode:'background', plan:'paste-json "new text"' }
  await assert.rejects(run(plan, d, new AbortController().signal), /CLIPBOARD_UNAVAILABLE/)
  assert.ok(!d.calls.some(call => call.method === 'typeText'))
})

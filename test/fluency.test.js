import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { apply } from '../src/plugin.js'
import { compile, formGoal } from '../src/workflow.js'
import { run } from '../src/run.js'
import { eligible } from '../src/single.js'
import { containsVisible, resolve, summarize } from '../src/surface.js'
import { fixture, output, finish } from './fixture.js'

const caps = {
  platform: 'macos', keyboard: ['app'], sessionLocked: false, systemInput: false,
  methods: ['invoke', 'click', 'scroll', 'pressKey', 'typeText', 'paste', 'mouseMove', 'drag', 'setValue', 'selectText'],
}
const target = { appHandle: 'app', windowId: 'main', caps }
const view = tree => summarize({ appHandle: 'app', windowId: 'main', focusedWindowId: 'main',
  tree, snapshotId: 'snap-1', truncated: false }, undefined)

test('pure AX requests are app-scoped so they do not wait for virtual-pointer animation', () => {
  const v = view('- [1] AXButton "Go"\n- [2] AXTextField valueWritable=true "Name" = "x"')
  const invoke = resolve({ op: 'find', text: 'Go' }, v, target, 'background')
  assert.equal(invoke.op.method, 'invoke')
  assert.deepEqual(invoke.op.params, { appHandle: 'app', snapshotId: 'snap-1', elementId: '1' })
  const set = resolve({ op: 'set', id: '2', text: 'y' }, v, target, 'background')
  assert.equal(set.op.method, 'setValue')
  assert.deepEqual(set.op.params, { appHandle: 'app', snapshotId: 'snap-1', elementId: '2', value: 'y' })
  const click = resolve({ op: 'click', x: 100, y: 200 }, v, target, 'background')
  assert.equal(click.op.params.windowId, 'main')
  const otherProvider = { ...target, caps: { ...caps, platform: 'windows' } }
  assert.equal(resolve({ op: 'find', text: 'Go' }, v, otherProvider, 'background').op.params.windowId, 'main')
})

test('filtered observations stay on the host path so their partial tree never seeds the snapshot cache', () => {
  const args = { op: 'act', app: 'Fixture', windowId: 'main', mode: 'background', plan: 'find 7' }
  assert.ok(eligible(args, 'app-handle'))
  assert.equal(eligible({ ...args, query: 'Count' }, 'app-handle'), undefined)
})

test('find uses semantic titles: ids, values and static labels cannot shadow the exact button', () => {
  const tree = [
    '- [1] AXScrollArea "Count 10"',
    '- [10] AXButton "10"',
    '- [11] AXButton "11"',
    '- [14] AXTextField valueWritable=true "Rate" = "1"',
    '- [16] AXStaticText "1"',
    '- [15] AXButton "1"',
    '- [17] AXButton "1 copy"',
  ].join('\n')
  const v = view(tree)
  assert.equal(resolve({ op: 'find', text: '1' }, v, target, 'background').op.params.elementId, '15')
  const dup = view(tree + '\n- [18] AXButton "1"')
  assert.throws(() => resolve({ op: 'find', text: '1' }, dup, target, 'background'), /unambiguous/)
  assert.match(resolve({ op: 'find', text: 'copy' }, v, target, 'background').op.params.elementId, /17/)
})

test('formGoal accepts only the closed edit+save sentence shape', () => {
  for (const goal of [
    '把名称改为松树，然后点击保存。',
    '把名称改为松树然后保存',
    '请把Title改成Blue，然后保存。只操作这个窗口。',
    '把名称改为北京，然后保存，只改这一项，其余不变',
  ]) assert.ok(formGoal(goal), goal)
  for (const goal of [
    '把名称改为上海，再把城市改为北京，然后保存',
    '把名称改为北京，如果为空就保存',
    '把名称改为北京，然后取消保存',
    '把名称改为北京，然后保存并发布',
  ]) assert.equal(formGoal(goal), undefined, goal)
})

test('single multi-line AXTextArea supports preflighted line replacement and checks selection', async () => {
  const d = fixture()
  const row = (text, selected) => `- [2] AXTextArea${selected ? ' selected' : ''} focused valueWritable=true selectionWritable=true = ${JSON.stringify(text)} selection=${selected ? `[0,${text.length}] selectedText=${JSON.stringify(text)}` : '[0,0]'}`
  const initial = 'Alpha\nBeta\n'
  const expected = 'First\nSecond\n'
  d.tree = row(initial, false)
  const original = d.call
  const inputs = []
  d.call = async (method, params, signal) => {
    if (method === 'pressKey' && params.key === 'a') {
      inputs.push('cmd+a')
      d.tree = row(initial, true)
      return { dispatched: true }
    }
    if (method === 'paste') {
      inputs.push('paste')
      assert.equal(params.text, expected)
      d.tree = row(expected, false)
      return { dispatched: true }
    }
    if (method === 'pressKey' && params.key === 's') {
      inputs.push('cmd+s')
      d.tree += '\nSaved'
      return { dispatched: true }
    }
    return original(method, params, signal)
  }
  const args = compile({ op: 'apply', app: 'Fixture', windowId: 'main', mode: 'background',
    replacements: [['Alpha', 'First'], ['Beta', 'Second']], until: 'Saved', timeoutMs: 50 })
  const r = await run(args, d, new AbortController().signal)
  assert.equal(r.status, 'matched')
  assert.deepEqual(inputs, ['cmd+a', 'paste', 'cmd+s'])
  assert.equal(r.metrics.dispatched, 3)
})

test('preflight rejects unsupported text layout before the select-all shortcut', async () => {
  const d = fixture()
  d.tree = '- [1] AXTextArea valueWritable=true = "Alpha\\nBeta\\n" selection=[0,0]\n- [2] AXTextArea valueWritable=true = "Other" selection=[0,0]'
  const original = d.call
  d.call = async (...a) => { if (a[0] === 'pressKey' || a[0] === 'paste') throw new Error('should not input'); return original(...a) }
  await assert.rejects(run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    plan: 'key cmd+a\nreplace-lines [["Alpha","First"]]\nkey cmd+s' }, d, new AbortController().signal),
  /verifiable plain-text surface/)
  assert.equal(d.calls.filter(c => ['pressKey', 'paste', 'invoke', 'setValue'].includes(c.method)).length, 0)
})

test('preflight rejects an oversized single-block result before cmd+a, but an already matched goal sends nothing', async () => {
  const d = fixture()
  const long = 'x'.repeat(4000)
  const row = text => `- [2] AXTextArea focused valueWritable=true selectionWritable=true = ${JSON.stringify(text)} selection=[0,0]`
  d.tree = row('Alpha\n' + long) + '\n- [3] AXStaticText "Done"'
  const inputs = []
  const original = d.call
  d.call = async (method, params, signal) => {
    if (['pressKey', 'paste', 'invoke'].includes(method)) inputs.push(method)
    return original(method, params, signal)
  }
  await assert.rejects(run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    plan: 'key cmd+a\nreplace-lines [["Alpha","' + 'y'.repeat(300) + '"]]\nkey cmd+s' }, d, new AbortController().signal),
  /selection limit/)
  assert.deepEqual(inputs, [])
  const done = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    until: 'Done', plan: 'key cmd+a\nreplace-lines [["Alpha","First"]]\nkey cmd+s' }, d, new AbortController().signal)
  assert.equal(done.status, 'matched')
  assert.deepEqual(inputs, [])
})

test('single-block plain text requires real focus and no formatting chrome', async () => {
  const d = fixture()
  const original = d.call
  d.call = async (...a) => {
    if (['pressKey', 'paste', 'invoke'].includes(a[0])) throw new Error('should not input')
    return original(...a)
  }
  for (const tree of [
    '- [2] AXTextArea valueWritable=true selectionWritable=true = "Alpha\\nBeta" selection=[0,0]',
    '- [1] AXToolbar\n- [2] AXTextArea focused valueWritable=true selectionWritable=true = "Alpha\\nBeta" selection=[0,0]',
  ]) {
    d.tree = tree
    await assert.rejects(run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
      plan: 'key cmd+a\nreplace-lines [["Alpha","First"]]\nkey cmd+s' }, d, new AbortController().signal),
    /plain-text surface/)
  }
  assert.equal(d.calls.filter(c => ['pressKey', 'paste', 'invoke'].includes(c.method)).length, 0)
})

test('visible predicates prefer leaf text over a stale window title', () => {
  const stale = view('- [0] AXWindow "白方走棋"\n  - AXStaticText = "黑方走棋"')
  assert.equal(containsVisible(stale, '白方走棋'), false)
  assert.equal(containsVisible(stale, '黑方走棋'), true)
  assert.equal(containsVisible(view('- [0] AXWindow "Saved"\n  - AXStaticText "Name"'), 'Saved'), false)
  assert.equal(containsVisible(view('- [0] AXWindow "Title"\n  - AXHeading "Saved"\n  - AXStaticText "Name"'), 'Saved'), true)
  assert.equal(containsVisible(view('- [0] AXWindow "Title"\n  - AXGroup description="Saved"\n  - AXStaticText "Name"'), 'Saved'), true)
  assert.equal(containsVisible(view('- [0] AXWindow "Saved"'), 'Saved'), true)
})

test('sameSnapshot resolves a fixed keypad plan once and reuses the same snapshot', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "7"\n- [2] AXButton "8"\n- [9] AXStaticText "ready"'
  const original = d.call
  const invoked = []
  d.call = async (method, params, signal) => {
    if (method === 'invoke') {
      invoked.push(params)
      return { dispatched: true }
    }
    return original(method, params, signal)
  }
  const r = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find 7\nfind 8' }, d, new AbortController().signal)
  assert.equal(r.status, 'dispatched')
  assert.equal(invoked.length, 2)
  assert.equal(invoked[0].snapshotId, invoked[1].snapshotId)
  assert.ok(!('windowId' in invoked[0]))
  assert.equal(d.calls.filter(c => c.method === 'getState').length, 2)
})

test('sameSnapshot falls back to normal approval for a risky button before input', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "7"\n- [2] AXButton "Send"'
  const original = d.call
  d.call = async (method, params, signal) => {
    if (method === 'invoke') return { dispatched: true }
    return original(method, params, signal)
  }
  const r = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find 7\nfind Send' }, d, new AbortController().signal)
  assert.equal(r.status, 'dispatched')
  assert.equal(d.approvals.length, 1)
  assert.ok(d.calls.filter(c => c.method === 'getState').length >= 3)
})

function harness() {
  const d = fixture(), entries = new Map(), programs = [], requests = []
  entries.set('cua_run_code', { name: 'cua_run_code' })
  const services = {
    userQuestions: { async ask({ questions: [item] }) {
      return { answers: [{ id: item.id, selected: [item.intent.approve] }] }
    } },
    llm: { stream(options) { requests.push(options); return (async function* () { yield output('done\n'); yield finish })() } },
  }
  const ctx = {
    on() {}, inject(_, fn) { fn({ skills: { register() {} } }) }, effect(fn) { return fn() },
    get: key => services[key],
    tools: {
      register(tool) { entries.set(tool.name, tool) }, get: key => entries.get(key),
      async execute({ calls: [call], signal }) {
        const args = JSON.parse(call.arguments)
        const logs = [], content = []
        const cua = ({ method, params }) => d.call(method, params, signal)
        const inspect = x => typeof x === 'string' ? logs.push(x + '\n') : content.push(x)
        programs.push(args.code)
        await vm.runInNewContext('(async()=>{' + args.code + '})()', { tools: { cua }, inspect },
          { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
        return { results: [{ result: { value: { logs }, content, isError: false } }], additionalContexts: [] }
      },
    },
  }
  const step = { declares: tool => entries.get(tool.name) === tool }
  const agent = { session: { id: 'one' }, model: { current: () => ({ provider: 'dsh', model: 'tiny' }) } }
  apply(ctx, {})
  const tool = entries.get('cua_flow')
  return { d, programs, requests, call: args => tool.execute(args, { agent, signal: new AbortController().signal, toolStep: step }) }
}

test('a retained fixed two-find plan and watch each stay in one program', async () => {
  const h = harness()
  h.d.tree = '- [1] AXButton "7"\n- [2] AXButton "8"\n- [9] AXStaticText "Count 0"'
  const original = h.d.call
  h.d.call = async (method, params, signal) => {
    if (method === 'invoke') {
      h.d.tree = h.d.tree.replace('Count 0', 'Count 1')
      return { dispatched: true }
    }
    return original(method, params, signal)
  }
  await h.call({ op: 'observe', app: 'Fixture' })
  const before = h.programs.length
  const r = await h.call({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find 7\nfind 8' })
  assert.equal(r.status, 'dispatched')
  assert.equal(r.metrics.dispatched, 2)
  assert.equal(r.metrics.combined, 1)
  assert.equal(h.programs.length - before, 1)
  assert.equal(h.requests.length, 0)
  const beforeWatch = h.programs.length
  const w = await h.call({ op: 'watch', app: 'Fixture', windowId: 'main', until: 'Count 1', timeoutMs: 100 })
  assert.equal(w.status, 'matched')
  assert.equal(h.programs.length - beforeWatch, 1)
})

test('sameSnapshot never batches navigation words; ordinary buttons reread between steps', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "One"\n- [2] AXButton "Two"'
  const original = d.call, invoked = []
  d.call = async (method, params, signal) => {
    if (method === 'invoke') { invoked.push(params); return { dispatched: true } }
    return original(method, params, signal)
  }
  const r = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find One\nfind Two' }, d, new AbortController().signal)
  assert.equal(r.status, 'dispatched')
  assert.equal(invoked.length, 2)
  assert.notEqual(invoked[0].snapshotId, invoked[1].snapshotId)
  assert.ok(d.calls.filter(c => c.method === 'getState').length >= 3)
})

test('sameSnapshot blocks a key already guarded on this frame before any input', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "7"\n- [2] AXButton "8"\n- [9] AXStaticText "Count 0"'
  d.guard = { key: null }
  const first = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    plan: 'find 7' }, d, new AbortController().signal)
  assert.equal(first.status, 'dispatched')
  const before = d.calls.filter(c => c.method === 'invoke').length
  const replay = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find 7\nfind 8' }, d, new AbortController().signal)
  assert.equal(replay.status, 'repeat-blocked')
  assert.equal(d.calls.filter(c => c.method === 'invoke').length, before)
})

test('a partially dispatched keypad burst leaves the failed key guarded', async () => {
  const d = fixture()
  d.tree = '- [1] AXButton "7"\n- [2] AXButton "8"'
  d.guard = { key: null }
  const original = d.call
  let failNext = true
  d.call = async (method, params, signal) => {
    if (method === 'invoke' && params.elementId === '2' && failNext) {
      failNext = false
      throw new Error('transport lost after dispatch')
    }
    return original(method, params, signal)
  }
  await assert.rejects(run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find 7\nfind 8' }, d, new AbortController().signal), /transport lost/)
  assert.equal(typeof d.guard.key, 'string')
  const attempts = d.calls.filter(c => c.method === 'invoke').length
  const retry = await run({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    plan: 'find 8' }, d, new AbortController().signal)
  assert.equal(retry.status, 'repeat-blocked')
  assert.equal(d.calls.filter(c => c.method === 'invoke').length, attempts)
})

test('a failed PTC burst carries its guard state back to the host', async () => {
  const h = harness()
  h.d.tree = '- [7] AXButton "7"\n- [8] AXButton "8"'
  const original = h.d.call
  let fail = true, attempts = 0
  h.d.call = async (method, params, signal) => {
    if (method === 'invoke') {
      attempts++
      if (params.elementId === '8' && fail) { fail = false; throw new Error('transport lost after dispatch') }
    }
    return original(method, params, signal)
  }
  await h.call({ op: 'observe', app: 'Fixture' })
  await assert.rejects(h.call({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    sameSnapshot: true, plan: 'find 7\nfind 8' }), /transport lost/)
  const guardedAt = attempts
  const retry = await h.call({ op: 'act', app: 'Fixture', windowId: 'main', mode: 'background',
    plan: 'find 8' })
  assert.equal(retry.status, 'repeat-blocked')
  assert.equal(attempts, guardedAt)
})

test('find ignores a text field value but can resolve a description-only button', () => {
  const v = view([
    '- [1] AXTextField valueWritable=true = "Go"',
    '- [2] AXButton description="保存" actions=["AXPress"]',
  ].join('\n'))
  assert.equal(resolve({ op: 'find', text: '保存' }, v, target, 'background').op.params.elementId, '2')
  const both = view('- [1] AXTextField valueWritable=true = "Go"\n- [2] AXButton "Go"')
  assert.equal(resolve({ op: 'find', text: 'Go' }, both, target, 'background').op.params.elementId, '2')
})

test('formGoal rejects negated and conditional clauses instead of saving them', () => {
  assert.equal(formGoal('把名称改为北京别改城市，然后保存'), undefined)
  assert.equal(formGoal('把名称改为 Alice if you can，然后保存'), undefined)
  assert.equal(formGoal('把名称改为Blue then save，然后保存'), undefined)
  assert.ok(formGoal('把名称改为Blue，然后保存'))
})

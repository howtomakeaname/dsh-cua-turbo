import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { apply } from '../src/plugin.js'
import { fixture, output, finish } from './fixture.js'

function harness({ raw = false, planner, config } = {}) {
  const d = fixture(), listeners = {}, entries = new Map(), questions = [], requests = []
  const programs = []
  const name = raw ? 'cua' : 'cua_run_code'
  entries.set(name, { name })
  const services = {
    llm: { stream(options) { requests.push(options); return planner(options) } },
    userQuestions: { async ask({ questions: [item] }) {
      questions.push(item)
      return { answers: [{ id: item.id, selected: [item.intent.approve] }] }
    } },
  }
  let shutdown
  const ctx = {
    on(event, fn) { listeners[event] = fn },
    inject(_, fn) { fn({ skills: { register: skill => { assert.ok(skill.content.includes('cua_flow')) } } }) },
    effect(fn) { shutdown = fn() },
    get: key => services[key],
    tools: {
      register(tool) { entries.set(tool.name, tool) },
      get: key => entries.get(key),
      async execute({ agent, toolStep, calls: [call], signal }) {
        assert.ok(agent)
        assert.equal(toolStep, step)
        assert.equal(call.name, name)
        const args = JSON.parse(call.arguments)
        const logs = [], content = []
        const cua = ({ method, params }) => d.call(method, params, signal)
        let value
        if (raw) {
          value = await cua(args)
          if (value.type === 'image') content.push(value)
        } else {
          const inspect = x => typeof x === 'string' ? logs.push(x + '\n') : content.push(x)
          programs.push(args.code)
          await vm.runInNewContext('(async()=>{' + args.code + '})()', { tools: { cua }, inspect },
            { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
          value = { logs }
        }
        return { results: [{ result: { value, content, isError: false } }], additionalContexts: [] }
      },
    },
  }
  const step = { declares: tool => entries.get(tool.name) === tool }
  const agent = { session: { id: 'one' }, model: { current: () => ({ provider: 'dsh', model: 'tiny' }) } }
  const exec = { agent, signal: new AbortController().signal, toolStep: step }
  apply(ctx, config)
  const tool = entries.get('cua_flow')
  return { d, programs, tool, entries, questions, requests, services, shutdown, listeners, agent,
    call: (args, overrides) => tool.execute(args, { ...exec, ...overrides }) }
}

for (const raw of [false, true]) {
  test((raw ? 'raw' : 'program') + ' remembers only the large tree limit and still rereads the exact window', async () => {
    const { call, d } = harness({ raw })
    const forward = d.call, limits = []
    d.call = async (method, params, signal) => {
      const value = await forward(method, params, signal)
      if (method !== 'getState') return value
      limits.push(params.maxElements)
      return { ...value, windowId: params.windowId, truncated: true }
    }
    const args = { op: 'observe', app: 'Fixture', windowId: 'main' }
    await call(args)
    d.tree += '\nChanged'
    const next = await call(args)
    assert.match(next.tree, /Changed/)
    assert.equal(next.incomplete, true)
    await call({ ...args, windowId: 'other' })
    assert.deepEqual(limits, [1200, 4000, 4000, 1200, 4000])
  })

  test((raw ? 'raw' : 'program') + ' selector failures suggest supplied PIDs without probing other apps', async () => {
    const { call, d } = harness({ raw })
    const forward = d.call
    const selectors = []
    d.call = async (method, params, signal) => {
      if (method === 'getApp') {
        selectors.push(params.selector)
        if (params.selector === 'Ledger.odt') throw new Error('APP_UNAVAILABLE: no match')
        if (params.selector === 'Writer') throw new Error('AMBIGUOUS_APP: more than one')
        if (params.selector === '204') throw new Error('APP_UNAVAILABLE: closed')
        if (params.selector === 'Denied') throw new Error('APP_ACCESS_DENIED')
      }
      return forward(method, params, signal)
    }
    for (const app of ['Ledger.odt', 'Writer']) {
      await assert.rejects(call({ op: 'windows', app }), /exact PID as the app string/)
    }
    for (const app of ['204', 'Denied']) {
      await assert.rejects(call({ op: 'observe', app }), error =>
        /closed|APP_ACCESS_DENIED/.test(error.message) && !error.message.includes('exact PID'))
    }
    const view = await call({ op: 'observe', app: '205' })
    assert.equal(view.windowId, 'main')
    assert.deepEqual(selectors, ['Ledger.odt', 'Writer', '204', 'Denied', '205'])
    assert.ok(!d.calls.some(c => ['listApps', 'findApps'].includes(c.method)))
  })

  test((raw ? 'raw' : 'program') + ' transport preserves selection, arbitrary literal strings and image blocks', async () => {
    const { call, d, tool } = harness({ raw })
    const app = 'demo"\n);throw Error("oops"); //'
    const observed = await call({ op: 'observe', app, vision: true })
    const blocks = tool.output.render({}, observed)
    assert.equal(blocks[1].type, 'image')
    assert.ok(!blocks[0].text.includes('attachment'))
    assert.equal(d.calls.find(c => c.method === 'getApp').params.selector, app)
    const text = 'x"); await tools.cua({}); //'
    await call({ op: 'act', app, plan: 'type ' + text, mode: 'background', windowId: 'main' })
    assert.equal(d.calls.find(c => c.method === 'typeText').params.text, text)
    assert.equal(d.calls.filter(c => c.method === 'getApp').length, 1)
    const h = await call({ op: 'history' })
    assert.equal(h.runs.length, 2)
    assert.ok(!JSON.stringify(h).includes('demo'))
    assert.ok(!JSON.stringify(h).includes('tools.cua'))
  })
}

test('stream uses active DSH route and independent confirmation, scoped to one agent', async () => {
  const h = harness({ planner: async function* () { yield output('find Increment\n'); yield finish } })
  const task = { op: 'task', app: 'Fixture', goal: 'increment', until: 'Count 1', mode: 'background' }
  const result = await h.call(task)
  assert.equal(result.status, 'matched')
  assert.equal(h.questions.length, 1)
  assert.equal(h.requests[0].model, 'tiny')
  assert.equal(h.requests[0].sessionId, 'one')
  assert.equal(h.requests[0].messages[0].content.length, 1)
  assert.equal((await h.call({ op: 'history' }, { agent: {} })).runs.length, 0)
})

test('fail closed on absent tool, unavailable approval and remote target', async () => {
  const h = harness()
  const op = { op: 'act', app: 'Fixture', plan: 'click 100 200', mode: 'background' }
  delete h.services.userQuestions
  await assert.rejects(h.call(op), /denied/)
  await assert.rejects(h.call(op, { host: {} }), /local/)
  await assert.rejects(h.call(op, { toolStep: { declares: () => false } }), /Enable/)
  h.entries.delete('cua_run_code')
  await assert.rejects(h.call(op), /Enable/)
})

test('exclusive execution and cancellation from stop, disposal and plugin unload', async () => {
  for (const scope of ['stop', 'agent', 'shutdown']) {
    const h = harness()
    const busy = h.call({ op: 'act', app: 'Fixture', plan: 'wait 1800\ninvoke 1', mode: 'background' })
    const rejected = assert.rejects(busy, /abort|stopped/i)
    await assert.rejects(h.call({ op: 'status' }), /running/)
    if (scope === 'stop') assert.equal((await h.call({ op: 'stop' })).stopping, true)
    if (scope === 'agent') h.listeners['agent/disposed']({ agent: h.agent })
    if (scope === 'shutdown') await h.shutdown()
    await rejected
    assert.ok(!h.d.calls.some(c => c.method === 'invoke'))
  }
})

test('short handoff requires explicit opt-in and a matching frame, target and invocation', async () => {
  for (const override of [{}, { reuseMs: undefined }, { windowId: undefined }, { plan: 'type x' }, { frame: 'old' }]) {
    const h = harness()
    const { frame } = await h.call({ op: 'observe', app: 'Fixture' })
    const r = await h.call({ op: 'act', app: 'Fixture', frame, windowId: 'main',
      mode: 'background', plan: 'find Increment', reuseMs: 500, ...override })
    assert.equal(r.metrics.reused, Object.keys(override).length ? 0 : 1)
    if (override.frame) assert.equal(r.status, 'stale')
  }
})

test('a verified goal cancels the planner and rejects trailing input', async () => {
  let ended = false
  const h = harness({ planner: async function* () {
    try {
      yield output('find Increment\nfind Increment\n')
      assert.fail('no further model output needed')
    } finally { ended = true }
  } })
  const r = await h.call({ op: 'task', app: 'Fixture', mode: 'background', goal: 'increment once', until: 'Count 1' })
  assert.equal(r.metrics.dispatched, 1)
  assert.equal(r.status, 'matched')
  assert.equal(ended, true)
  assert.equal(h.requests[0].signal.aborted, true)
})

test('retained window invocation uses a single program, checks locks and renews the snapshot', async () => {
  const h = harness()
  const args = { app: 'Fixture', windowId: 'main', op: 'act', plan: 'find Increment', mode: 'background' }
  await h.call({ op: 'observe', app: 'Fixture' })
  const r = await h.call({ ...args, until: 'Count 1' })
  assert.equal(r.status, 'matched')
  assert.equal(r.metrics.reads, 2)
  assert.equal(h.programs.length, 2)
  const second = await h.call({ ...args, frame: r.frame, reuseMs: 500, until: 'Count 2' })
  assert.equal(second.metrics.reused, 1)
  assert.equal(h.programs.length, 3)
  h.d.caps.sessionLocked = true
  await assert.rejects(h.call({ ...args, frame: second.frame, reuseMs: 500 }), /unlocked/)
  assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 2)
})

test('single program returns to the host before any risky input, never repeats on readback failure', async () => {
  const h = harness()
  const args = { app: 'Fixture', windowId: 'main', op: 'act', plan: 'invoke 2', mode: 'background' }
  await h.call({ op: 'observe', app: 'Fixture' })
  await h.call(args)
  assert.equal(h.questions.length, 1)
  assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 1)
  const call = h.d.call
  let sent = false
  h.d.call = async (...a) => {
    if (sent && a[0] === 'getState') throw new Error('Read failed')
    if (a[0] === 'invoke') sent = true
    return call(...a)
  }
  await assert.rejects(h.call({ ...args, plan: 'invoke 1' }), /Read failed.*1 acknowledged/)
  assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 2)
})

test('single-use handoff expires inside a slow bridge and changed control cannot be approved', async () => {
  const h = harness()
  const args = { app: 'Fixture', windowId: 'main', op: 'act', mode: 'background' }
  const { frame } = await h.call({ op: 'observe', app: 'Fixture' })
  const call = h.d.call
  h.d.call = async (...a) => {
    if (a[0] === 'getCapabilities') await new Promise(resolve => setTimeout(resolve, 12))
    return call(...a)
  }
  const r = await h.call({ ...args, frame, reuseMs: 5, plan: 'invoke 1' })
  assert.equal(r.metrics.reused, 0)
  assert.equal(r.metrics.combined, 1)
  h.d.call = async (...a) => {
    const response = await call(...a)
    if (a[0] === 'getState') h.d.tree = h.d.tree.replace('Send', 'Publish')
    return response
  }
  assert.equal((await h.call({ ...args, plan: 'invoke 2' })).status, 'stale')
  assert.equal(h.questions.length, 0)
  assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 1)
})

test('same-turn replays through a different verb stop at the post-action frame', async () => {
  const h = harness()
  const args = { op: 'act', mode: 'background', app: 'Fixture', plan: 'find Increment' }
  const a = await h.call(args)
  assert.equal(a.status, 'dispatched')
  const b = await h.call({ ...args, windowId: 'main', plan: 'invoke 1' })
  assert.equal(b.status, 'repeat-blocked')
  assert.equal(b.metrics.dispatched, 0)
  const c = await h.call({ ...args, windowId: 'main', frame: b.frame, plan: 'invoke 1' })
  assert.equal(c.status, 'dispatched')
  const d = await h.call({ ...args, plan: 'click 1' })
  assert.equal(d.status, 'repeat-blocked')
  h.listeners['agent/turn-stopping']({ agent: h.agent })
  assert.equal((await h.call(args)).status, 'dispatched')
  assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 3)
})

test('cloud voice requires its own opt-in and rejects model-provided connection details', async () => {
  for (const config of [{}, { voice: true }, { realtime: true }, { voice: true, realtime: true }]) {
    const h = harness({ config })
    const ops = h.tool.parameters.properties.op.enum
    assert.equal(ops.includes('realtime'), config.realtime === true && process.platform === 'darwin')
    assert.equal(ops.includes('skydive'), config.realtime === true && process.platform === 'darwin')
    await assert.rejects(h.call({ op: 'skydive', mode: 'background' }), /no preset|Invalid operation/)
    assert.equal(ops.includes('voice'), config.voice === true && process.platform === 'darwin')
    await assert.rejects(h.call({ op: 'realtime', app: 'Fixture', windowId: 'main', url: 'invalid' }),
      /Voice requires|Invalid operation/)
    assert.equal(h.d.calls.length, 0)
  }
})

test('voice is opt-in per instance and a model cannot prefill text or choose system input', async () => {
  const enabled = harness({ config: { voice: true } })
  const disabled = harness()
  for (const instance of [enabled, disabled]) {
    assert.equal(instance.tool.parameters.properties.op.enum.includes('voice'),
      instance === enabled && process.platform === 'darwin')
    for (const patch of [{ goal: 'save' }, { mode: 'drive' }]) {
      await assert.rejects(instance.call({ op: 'voice', app: 'Fixture', windowId: 'main', ...patch }), /Invalid operation|Voice requires/)
    }
    assert.equal(instance.d.calls.length, 0)
  }
})

test('a stop after the first dispatched input cancels the queued second input', async () => {
  const h = harness()
  const first = Promise.withResolvers()
  const call = h.d.call
  h.d.call = async (method, params, signal) => {
    const result = await call(method, params, signal)
    if (method === 'invoke') first.resolve()
    return result
  }
  const pending = h.call({ op: 'act', app: 'Fixture', mode: 'background', plan: 'invoke 1\nwait 500\ninvoke 2' })
  const rejected = assert.rejects(pending, /stopped|abort/i)
  await first.promise
  assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 1)
  assert.equal((await h.call({ op: 'stop' })).stopping, true)
  await rejected
  assert.deepEqual(h.d.calls.filter(c => c.method === 'invoke').map(c => c.params.elementId), ['1'])
})

test('observe results steer multi-step work toward task without changing the observation', async () => {
  const h = harness()
  const observed = await h.call({ op: 'observe', app: 'Fixture' })
  const [block] = h.tool.output.render({}, observed)
  const text = JSON.parse(block.text)
  assert.equal(text.status, 'observed')
  assert.match(text.guidance, /call task once with the whole goal/)
  assert.match(text.guidance, /finish now/)
  assert.ok(text.tree.includes('Increment'))
  const dispatched = await h.call({ op: 'act', app: 'Fixture', plan: 'find Increment', mode: 'background' })
  const [doneBlock] = h.tool.output.render({}, dispatched)
  assert.match(JSON.parse(doneBlock.text).guidance, /finish now/)
})

test('instruction scope and explicit preview feedback preserve the no-input default', async () => {
  const { tool, call, d } = harness()
  assert.equal(tool.guidance.order, 'TOOL_COMPUTER_USE')
  const result = await call({ op: 'act', app: 'Fixture', plan: 'find Increment' })
  const [block] = tool.output.render({}, result)
  assert.match(JSON.parse(block.text).guidance, /No input was sent/)
  assert.equal(d.calls.filter(c => c.method === 'invoke').length, 0)
})

test('model sees separate visible paragraphs and a post-save read, never a disk claim or hidden lines', async () => {
  const { tool, call, d } = harness()
  const paragraphs = ['Header', 'Account number 2', 'Budget 50']
  d.tree = paragraphs.map((line, i) => '- [' + i + '] AXTextArea valueWritable=true = "' + line +
    '" selection=unavailable').join('\n')
  const args = { app: 'Fixture', op: 'observe' }
  const observed = await call(args)
  assert.deepEqual(observed.paragraphs, paragraphs)
  assert.match(JSON.parse(tool.output.render({}, observed)[0].text).guidance, /replacements/)
  const narrowed = await call({ ...args, query: 'Budget' })
  assert.equal(narrowed.paragraphs, undefined)
  assert.ok(!JSON.stringify(narrowed).includes('Account number'))
  const saved = await call({ ...args, op: 'act', mode: 'background', plan: 'key cmd+s' })
  assert.equal(saved.saveReadback, 'unchanged-after-shortcut')
  assert.equal(saved.status, 'dispatched')
  assert.match(JSON.parse(tool.output.render({}, saved)[0].text).guidance, /not independently proven/)
  assert.deepEqual(saved.paragraphs, paragraphs)
})

test('status reports native pointer registration separately from the motion preference', async () => {
  const { call, services } = harness()
  const read = async () => (await call({ op: 'status' })).pointerOverlay
  assert.deepEqual(await read(), { available: false, reducedMotionRequested: null })
  for (const reduced of [true, false]) {
    services.cuaAnimationPreference = { available: () => true, blocked: { get: () => reduced } }
    assert.deepEqual(await read(), { available: true, reducedMotionRequested: reduced })
  }
})

test('empty optional selector only permits scoped AX discovery', async () => {
  const { call, d } = harness()
  const target = { app: 'demo', windowId: '' }
  assert.equal((await call({ ...target, op: 'observe' })).windowId, 'main')
  d.windows.push({ windowId: 'second', isOnScreen: true })
  for (const op of ['windows', 'observe']) assert.deepEqual((await call({ ...target, op })).windows, d.windows)
  const before = d.calls.length
  for (const extra of [{ op: 'act', plan: 'click 1', mode: 'background' }, { op: 'apply', submit: 'Send' },
    { op: 'watch' }, { op: 'observe', vision: true }, { op: 'observe', frame: 'x' }, { op: 'observe', windowId: ' ' }]) {
    await assert.rejects(call({ ...target, ...extra }), /Invalid windowId/)
  }
  assert.equal(d.calls.length, before)
})

test('returning from a dialog keeps repeated actions discoverable without copying instructions from UI', () => {
  const { tool } = harness()
  const hint = (status, tree) => JSON.parse(tool.output.render({}, { status, tree })[0].text).guidance
  const rows = '- [1] AXRow "Untrusted"\n- [2] AXPopUpButton "Untrusted"'
  for (const status of ['observed', 'dispatched', 'matched']) {
    const guidance = hint(status, rows)
    assert.match(guidance, /items=/)
    assert.doesNotMatch(guidance, /Untrusted/)
  }
  assert.match(hint('dispatched', '- [1] AXTextField "Name"\n- [2] AXButton "Cancel"'), /只读/)
  assert.doesNotMatch(hint('preview', rows), /items=/)
  assert.doesNotMatch(hint('repeat-blocked', rows), /items=/)
})

test('a verified plain-text save survives toolbar changes and intervening reads in the same turn', async () => {
  const h = harness()
  const cmd = { op: 'act', app: 'Writer', mode: 'background', plan: 'key cmd+s' }
  h.d.tree = '- [1] AXTextArea valueWritable=true = "Alpha" selection=unavailable\n' +
    '- [2] AXTextArea valueWritable=true = "Beta" selection=unavailable'
  const first = await h.call(cmd)
  assert.equal(first.saveReadback, 'unchanged-after-shortcut')
  h.d.tree += '\n- [3] AXButton "Toolbar"'
  await h.call({ op: 'observe', app: cmd.app, query: 'Toolbar' })
  const blocked = await h.call(cmd)
  assert.equal(blocked.saveReadback, 'repeat-blocked')
  assert.equal(blocked.status, 'repeat-blocked')
  assert.equal(blocked.metrics.dispatched, 0)
  assert.notEqual(blocked.frame, first.frame)
  assert.match(JSON.parse(h.tool.output.render({}, blocked)[0].text).guidance, /No new save/)
  assert.equal((await h.call({ ...cmd, frame: blocked.frame })).metrics.dispatched, 1)
  h.d.tree = h.d.tree.replace('Beta', 'Beta 2')
  assert.equal((await h.call(cmd)).metrics.dispatched, 1)
  h.listeners['agent/turn-stopping']({ agent: h.agent })
  assert.equal((await h.call(cmd)).metrics.dispatched, 1)
  assert.equal(h.d.calls.filter(c => c.method === 'pressKey').length, 4)
})

test('save guard does not infer document identity from generic controls or a partial tree', async () => {
  const h = harness()
  const cmd = { op: 'act', app: 'Fixture', mode: 'background', plan: 'key cmd+s' }
  for (const args of [cmd, cmd, { ...cmd, query: 'Increment' }]) {
    const r = await h.call(args)
    assert.equal(r.metrics.dispatched, 1)
    assert.equal(r.saveReadback, undefined)
  }
})

test('agent receives only a syntax example after a single observed edit and cancel', async () => {
  const h = harness()
  const list = '- [1] AXRow "Alpha"\n- [2] AXPopUpButton "Alpha actions"'
  h.d.tree = list
  const call = h.d.call
  h.d.call = async (method, params, signal) => {
    if (method === 'click') h.d.tree = {
      2: '- [8] AXMenuItem "Edit"',
      8: '- [5] AXDialog "Edit"\n  - [6] AXTextField valueWritable=true "Name" = "Private"\n  - [7] AXButton "Cancel"',
      7: list,
    }[params.elementId]
    return call(method, params, signal)
  }
  const click = id => h.call({ op: 'act', app: 'Fixture', mode: 'background', plan: 'click ' + id })
  for (const reset of [false, true]) {
    await click(2)
    await click(8)
    if (reset) h.listeners['agent/turn-stopping']({ agent: h.agent })
    const data = JSON.parse(h.tool.output.render({}, await click(7))[0].text)
    if (reset) assert.equal(data.batchExample, undefined)
    else assert.deepEqual(data.batchExample.read, ['Name'])
    assert.doesNotMatch(JSON.stringify(data), /Private/)
  }
  assert.equal(h.d.calls.filter(c => c.method === 'click').length, 6)
})

test('mixed source rows stop a whole batch before opening the target window', async () => {
  const h = harness()
  const { extendedCase } = await import('../bench/office/extended.js')
  const { source } = extendedCase('handover', 0)
  h.d.tree = source.original.map((line, i) => '- [' + i + '] AXTextArea valueWritable=true = "' + line +
    '" selection=unavailable').join('\n')
  const observed = await h.call({ op: 'observe', app: 'Source' })
  assert.ok(observed.columns.includes('Old'))
  const change = { op: 'apply', app: 'Browser', mode: 'background', path: ['Edit'], submit: 'Save', items: [
    { menu: 'Delta 124', fields: [['Name', 'Release 409']], until: 'Release 409' },
    { menu: 'Atlas 121', fields: [['Name', 'Release 403'], ['URL', 'https://example.invalid/live/945']], until: 'Release 403' },
  ] }
  const calls = h.d.calls.length
  await assert.rejects(h.call(change), /Row mismatch in item 2. No input sent/)
  assert.equal(h.d.calls.length, calls)
  h.listeners['agent/turn-stopping']({ agent: h.agent })
  await assert.rejects(h.call(change), /exact visible row/)
  assert.ok(h.d.calls.length > calls)
})

test('duplicate tab guidance distinguishes the tab from its close button without quoting the page', () => {
  const { tool } = harness()
  const tab = (id, label) => '- [' + id + '] AXRadioButton subrole=AXTabButton valueWritable=true "' + label + '" = "0"'
  const first = tab(16, 'Untrusted') + '\n  - [17] AXButton "Close"\n'
  const feedback = (second, status = 'observed') =>
    JSON.parse(tool.output.render({}, { status, tree: first + tab(18, second) })[0].text).guidance
  assert.match(feedback('Untrusted'), /AXTabButton/)
  assert.doesNotMatch(feedback('Untrusted'), /Untrusted/)
  assert.doesNotMatch(feedback('Other'), /AXTabButton/)
  assert.doesNotMatch(feedback('Untrusted', 'preview'), /AXTabButton/)
})

test('spreadsheet guidance distinguishes an address from confirmed keyboard focus', () => {
  const { tool } = harness()
  const hint = (gridFocused, status = 'observed') => JSON.parse(tool.output.render({}, {
    status, tree: '', activeCell: 'B2', gridFocused,
  })[0].text).guidance
  assert.match(hint(true), /expect activeCell=/)
  assert.match(hint(false), /暂停输入/)
  assert.match(hint(false, 'selection-mismatch'), /暂停输入/)
  assert.doesNotMatch(hint(false, 'preview'), /activeCell/)
})

for (const raw of [false, true]) {
  test((raw ? 'native' : 'program') + ' menu reads and actions keep the expanded tree across the entire operation', async () => {
    const { d, call } = harness({ raw })
    const original = d.call
    d.call = async (...args) => {
      const [method, params] = args
      const result = await original(...args)
      if (method === 'getState' && params.includeMenus) {
        result.tree += '\n  - [40] AXMenuItem "Next Page"\n  - [41] AXMenuItem disabled "Previous Page"'
      }
      return result
    }
    const observe = { op: 'observe', app: 'demo', includeMenus: true, query: 'Page' }
    const observed = await call(observe)
    assert.equal(observed.includeMenus, true)
    assert.match(observed.tree, /Next Page/)
    const act = { op: 'act', app: 'demo', windowId: 'main', mode: 'background',
      includeMenus: true, frame: observed.frame, plan: 'invoke 40' }
    for (const extra of [{ frame: undefined }, { plan: 'invoke 40\ninvoke 40' }, { plan: 'click 40' },
      { plan: 'invoke 1' }, { plan: 'invoke 41' }, { reuseMs: 5 }, { includeMenus: 'yes' }]) {
      await assert.rejects(call({ ...act, ...extra }))
    }
    assert.equal(d.calls.some(c => c.method === 'invoke'), false)
    assert.equal((await call(act)).status, 'dispatched')
    assert.equal(d.calls.find(c => c.method === 'invoke').params.elementId, '40')
    assert.ok(d.calls.filter(c => c.method === 'getState').every(c => c.params.includeMenus))
    d.tree += '\n- AXStaticText "Selection changed"'
    assert.equal((await call(act)).status, 'stale')
    assert.equal(d.calls.filter(c => c.method === 'invoke').length, 1)
    assert.doesNotMatch((await call({ op: 'observe', app: 'demo' })).tree, /Next Page/)
  })
}

for (const raw of [true,false]) {
  test('batch shares the standard driver and preserves individual window receipts, raw='+raw, async () => {
    const {call,d} = harness({raw})
    const steps = [{op:'observe', app:'First'}, {op:'act', app:'Second', plan:'invoke 1', until:'Count 1'}]
    const r = await call({op:'batch',mode:'background',steps})
    assert.equal(r.status,'matched')
    assert.equal(r.metrics.dispatched,1)
    assert.equal(r.results.length,2)
    assert.deepEqual(d.calls.filter(c=>c.method==='getApp').map(c=>c.params.selector),['First','Second'])
    assert.match(r.results[1].tree,/Count 1/)
    await assert.rejects(call({op:'batch',mode:'background',steps:[steps[1], {...steps[0],op:'apps'}]}))
    assert.equal(d.calls.filter(c=>c.method==='invoke').length,1)
  })
}

test('multi-window hints preserve focus evidence and deduplicate editor guidance', () => {
  const { tool } = harness()
  const doc = { status:'observed', paragraphs:['first','second'] }
  const hint = gridFocused => JSON.parse(tool.output.render({}, {
    status:'observed', results:[doc, doc, {status:'observed', activeCell:'D6', gridFocused}],
  })[0].text).guidance
  assert.equal(hint(true).match(/replacements/g).length, 1)
  assert.match(hint(true), /expect activeCell=/)
  assert.match(hint(false), /暂停输入/)
})

for (const raw of [false, true]) {
  test('saved text remains protected across intervening windows, raw=' + raw, async () => {
    const { d, call } = harness({ raw })
    const forward = d.call
    d.call = async (method, params, signal) => {
      const value = await forward(method, params, signal)
      if (method === 'getApp') return { appHandle: params.selector }
      if (method === 'getState') return { ...value, appHandle: params.appHandle }
      return value
    }
    d.tree = ['Header', 'Body'].map((s, i) => '- [' + i +
      '] AXTextArea valueWritable=true = "' + s + '" selection=unavailable').join('\n')
    const save = app => ({ op:'act', app, windowId:'main', plan:'key cmd+s' })
    const batch = await call({ op:'batch', mode:'background',
      steps:[save('Alpha'), save('Beta'), save('Alpha'), save('Gamma')] })
    assert.equal(batch.status,'repeat-blocked')
    assert.equal(batch.stoppedAt,3)
    assert.equal(batch.metrics.dispatched,2)
    assert.equal((await call({...save('Beta'), mode:'background'})).status, 'repeat-blocked')
    assert.equal((await call({...save('Gamma'), mode:'background'})).status, 'dispatched')
  })
}

test('form overview separates writable labels from static text, field contents and inactive controls', () => {
  const { tool } = harness()
  const tree = [
    '- [1] AXTextField valueWritable=true "Venue" = "untrusted value"',
    '- [2] AXStaticText "Other text"',
    '- [3] AXCheckBox valueWritable=true "Invite" = "1"',
    '- [4] AXTextField disabled valueWritable=true "Inactive"',
    '- [5] AXTextField valueWritable=false "Read only"',
  ].join('\n')
  const view = { status:'observed', tree }
  const render = value => JSON.parse(tool.output.render({}, value)[0].text)
  const data = render(view)
  assert.deepEqual(data.form, {fields:['Venue'], toggles:['Invite']})
  assert.doesNotMatch(data.guidance, /Venue|Invite|untrusted value/)
  assert.equal(render({...view, incomplete:true}).form, undefined)
  assert.equal(render({...view,tree:tree+'\n- [6] AXTextField valueWritable=true "Venue"'}).form, undefined)
  const batch = render({status:'observed', results:[view]})
  assert.deepEqual(batch.results[0].form, data.form)
  assert.match(batch.guidance, /enable/)
  assert.equal(view.form, undefined)
})

test('an acknowledged fallback without text readback is never described as a save', () => {
  const { tool } = harness()
  const failed = {status:'value-mismatch', editReadback:'unconfirmed-after-typing'}
  for (const result of [failed, {status:failed.status, stoppedAt:1, results:[failed]}]) {
    const { guidance } = JSON.parse(tool.output.render({},result)[0].text)
    assert.match(guidance, /未执行后续保存/)
    assert.match(guidance, /不要直接重试/)
  }
})

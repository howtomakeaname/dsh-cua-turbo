import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { apply } from '../src/plugin.js'
import { fixture, output, finish } from './fixture.js'

function harness({ raw = false, planner, config, truncateAt } = {}) {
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
      guard(fn) { listeners.guard = fn },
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
          await vm.runInNewContext('(async()=>{' + args.code + '})()', { tools: { cua }, inspect, performance, setTimeout },
            { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
          value = { logs, outputTruncated: programs.length === truncateAt }
        }
        return { results: [{ result: { value, content, isError: false } }], additionalContexts: [] }
      },
    },
  }
  const step = { declares: tool => entries.get(tool.name) === tool }
  const agent = { session: { id: 'one' }, model: { current: () => ({ provider: 'dsh', model: 'tiny' }) } }
  const exec = { agent, signal: new AbortController().signal, toolStep: step, concludeTurn() {} }
  apply(ctx, config)
  const tool = entries.get('cua_flow')
  return { d, programs, tool, entries, questions, requests, services, shutdown, listeners, agent,
    call: (args, overrides) => tool.execute(args, { ...exec, ...overrides }) }
}

for (const raw of [false, true]) {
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
    await assert.rejects(call({ op: 'observe', app: '204' }), error =>
      /closed/.test(error.message) && !error.message.includes('exact PID'))
    const view = await call({ op: 'observe', app: '205' })
    assert.equal(view.windowId, 'main')
    assert.equal((await call({ op: 'observe', app: 'Denied' })).reason, 'ACCESS_DENIED')
    assert.deepEqual(selectors, ['Ledger.odt', 'Writer', '204', '205', 'Denied'])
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

for (const raw of [true, false]) {
  test('Windows planner and full RuntimeIds survive ' + (raw ? 'cua' : 'cua_run_code'), async () => {
    const h = harness({ raw, planner: async function* () { yield output('find 完成\ndone\n'); yield finish } })
    Object.assign(h.d.caps, { platform: 'windows', keyboard: ['window'] })
    h.d.tree = '- [7/400/-2] Button "完成" patterns=["Invoke"]'
    const app = 'C:\\文档 测试\\Editor.exe'
    const r = await h.call({ op: 'task', app, mode: 'background', goal: '完成这项工作' })
    assert.equal(r.status, 'dispatched')
    assert.equal(h.d.calls.find(c => c.method === 'invoke').params.elementId, '7/400/-2')
    assert.match(h.requests[0].system, /Never repeat a set ID/)
    assert.equal(h.d.calls.find(c => c.method === 'getApp').params.selector, app)
    assert.match(h.requests[0].system, /Windows UI Automation/)
    assert.match(h.requests[0].system, /check and uncheck ONLY to toggle AXCheckBox/)
    assert.doesNotMatch(h.requests[0].system, /cmd\+|replace-lines/)
    const one = await h.call({ op: 'act', app, mode: 'background', windowId: 'main', frame: r.frame, plan: 'invoke 7/400/-2' })
    assert.equal(one.status, 'dispatched')
    if (!raw) assert.equal(one.metrics.combined, 1)
  })

  test('Windows Ctrl+A stops before typing into a different Edit via ' + (raw ? 'cua' : 'cua_run_code'), async () => {
    const { d, call } = harness({ raw })
    Object.assign(d.caps, { platform: 'windows', keyboard: ['window'] })
    const fields = focused => [1, 2].map(n =>
      '- [42/' + n + '] Edit' + (focused === n ? ' focused' : '') +
      ' valueWritable=true selectionWritable=true "Field" = "old" selection=[0,0]').join('\n')
    d.tree = fields(1)
    const forward = d.call
    d.call = async (method, params, signal) => {
      const result = await forward(method, params, signal)
      if (method === 'pressKey') d.tree = fields(2)
      return result
    }
    const result = await call({ op: 'act', app: 'Editor', mode: 'background', plan: 'key ctrl+a\ntype new' })
    assert.equal(result.status, 'selection-mismatch')
    assert.equal(result.metrics.dispatched, 1)
    assert.deepEqual(d.calls.filter(c => ['getState', 'pressKey', 'typeText'].includes(c.method)).map(c => c.method),
      ['getState', 'pressKey', 'getState'])
  })
}

const edit = { app: 'Editor', op: 'act', mode: 'background', windowId: 'main', plan: 'fill Body = new' }

function windowsEditor(options) {
  const h = harness(options)
  const { d } = h
  const document = value => '- [42/-7] Document valueWritable=true "Body" = ' + JSON.stringify(value)
  d.caps.platform = 'windows'
  d.tree = document('original')
  const call = d.call
  d.call = async (method, params, signal) => {
    const response = await call(method, params, signal)
    if (method === 'setValue') d.tree = document(params.value)
    return response
  }
  return h
}

test('Windows auto vision distinguishes UIA documents, protected edits and empty windows', async () => {
  for (const raw of [true, false]) {
    const h = windowsEditor({ raw, planner: async function* () { yield output('done\n'); yield finish } })
    h.d.caps.methods.push('screenshot')
    const check = async count => {
      const result = await h.call({ op: 'task', app: 'Editor', goal: 'Read the window', mode: 'preview' })
      assert.equal(result.metrics.autoScreenshots, count)
      assert.equal(result.metrics.screenshotCalls, count)
      assert.equal(h.requests.at(-1).messages[0].content.length, 1 + count)
    }
    await check(0)
    assert.match(h.requests.at(-1).system, /request-image/)
    h.d.tree = '- [42/1] Edit focused valueWritable=true "Entry" = unavailable'
    await check(0)
    assert.doesNotMatch(h.requests.at(-1).system, /request-image/)
    h.d.tree = '- [42/1] Window "Canvas"'
    await check(1)
  }
})

test('Windows paste asks for clipboard approval without disclosing the text', async () => {
  const h = windowsEditor()
  const result = await h.call({ ...edit, plan: 'paste ordinary-content' })
  assert.equal(result.status, 'dispatched')
  assert.equal(h.questions.length, 1)
  assert.match(h.questions[0].question, /剪贴板/)
  assert.doesNotMatch(JSON.stringify(h.questions), /ordinary-content/)
})

test('Windows batches each write with its own readback, retaining every scoped snapshot', async () => {
  const values = ['first', 'x"); await tools.cua({}); //', '中文😀', 'original']
  const plan = values.map(value => 'fill Body = ' + value).join('\n')
  for (const raw of [false, true]) {
    const h = windowsEditor({ raw })
    const result = await h.call({ ...edit, plan })
    assert.equal(result.status, 'dispatched')
    assert.equal(result.metrics.dispatched, 4)
    assert.equal(result.metrics.reads, 5)
    assert.equal(result.metrics.axCalls, 5)
    assert.equal(result.metrics.calls, h.d.calls.length)
    assert.equal(h.programs.length, raw ? 0 : 5)
    const actions = h.d.calls.slice(2)
    assert.deepEqual(actions.map(c => c.method), ['getState', ...values.flatMap(() => ['setValue', 'getState'])])
    for (const [i, value] of values.entries()) {
      const { params } = actions[2 * i + 1]
      assert.equal(params.snapshotId, String(i + 1))
      assert.equal(params.elementId, '42/-7')
      assert.equal(params.value, value)
      assert.deepEqual({ ...actions[2 * i + 2].params }, { ...actions[0].params })
    }
  }
})

test('a truncated Windows readback expands once and subsequent writes use the expanded tree', async () => {
  const h = windowsEditor()
  const call = h.d.call
  const bounds = []
  h.d.call = async (...args) => {
    const response = await call(...args)
    if (args[0] === 'getState') {
      bounds.push(args[1].maxElements)
      if (bounds.length === 2) response.truncated = true
    }
    return response
  }
  const result = await h.call({ ...edit, plan: 'fill Body = first\nfill Body = second' })
  assert.equal(result.status, 'dispatched')
  assert.deepEqual(bounds, [1200, 1200, 4000, 4000])
  assert.equal(result.metrics.expandedCalls, 2)
  assert.equal(result.metrics.calls, h.d.calls.length)
  assert.deepEqual(h.d.calls.filter(c => c.method === 'setValue').map(c => c.params.snapshotId), ['1', '3'])
})

test('Windows write batching preserves approval and excludes previews and drive mode', async () => {
  const h = windowsEditor()
  assert.equal((await h.call({ ...edit, mode: 'preview' })).status, 'preview')
  assert.equal(h.d.calls.some(c => c.method === 'setValue'), false)
  delete h.services.userQuestions
  const blocked = await h.call({ ...edit, plan: 'fill Body = publish' })
  assert.equal(blocked.status, 'blocked')
  assert.equal(blocked.reason, 'ACCESS_DENIED')
  assert.equal(blocked.metrics.dispatched, 0)
  assert.ok(h.listeners.guard({ agent: h.agent }))
  assert.equal(h.d.calls.some(c => c.method === 'setValue'), false)
  const drive = windowsEditor()
  assert.equal((await drive.call({ ...edit, mode: 'drive' })).status, 'dispatched')
  assert.equal(drive.programs.length, 3)
})

test('a failed Windows readback can retry only the observation, never the write', async () => {
  for (const transient of [true, false]) {
    const h = windowsEditor()
    const call = h.d.call
    let reads = 0
    h.d.call = async (...args) => {
      const response = await call(...args)
      if (args[0] === 'getState' && ++reads === 2) throw new Error(transient ? 'NATIVE_ERROR' : 'Access denied')
      return response
    }
    if (transient) {
      const result = await h.call(edit)
      assert.equal(result.status, 'dispatched')
      assert.equal(reads, 3)
      assert.equal(result.metrics.retries, 1)
      assert.equal(result.metrics.axCalls, 3)
      assert.equal(result.metrics.calls, h.d.calls.length)
    } else {
      await assert.rejects(h.call(edit), /Access denied.*1 acknowledged/)
      assert.equal(reads, 2)
    }
    assert.equal(h.d.calls.filter(c => c.method === 'setValue').length, 1)
  }
})

test('a lost Windows acknowledgement reports an uncertain write without replaying it', async () => {
  const h = windowsEditor({ truncateAt: 2 })
  await assert.rejects(h.call({ ...edit, plan: 'fill Body = first\nfill Body = second' }),
    /write may have been applied.*Observe before retrying.*Truncated CUA response/)
  assert.equal(h.d.calls.filter(c => c.method === 'setValue').length, 1)
  assert.match(h.d.tree, /"first"/)
})

test('a failed Windows text selection prompts the model to check the editor', async () => {
  const h = windowsEditor()
  h.d.tree = h.d.tree.replace('Document ', 'Document selectionWritable=true ')
  const result = await h.call({ ...edit, plan: 'select 42/-7 original\ntype new' })
  assert.equal(result.status, 'selection-mismatch')
  const { guidance } = JSON.parse(h.tool.output.render({}, result)[0].text)
  assert.match(guidance, /text selection/)
  assert.doesNotMatch(guidance, /activeCell/)
})

test('Windows stops after an uncertain write or wrong target, including streamed steps', async () => {
  for (const failure of ['throw', 'refused', 'wrong window', 'new editor']) {
    const h = windowsEditor({ planner: async function* () {
      yield output('fill Body = first\nfill Body = second\ndone\n')
      yield finish
    } })
    const call = h.d.call
    let writes = 0
    h.d.call = async (...args) => {
      const response = await call(...args)
      if (args[0] === 'setValue') {
        writes++
        if (failure === 'throw') throw new Error('NATIVE_ERROR')
        if (failure === 'refused') return { dispatched: false }
      }
      if (writes && args[0] === 'getState') {
        if (failure === 'wrong window') Object.assign(response, { windowId: 'other', truncated: true })
        if (failure === 'new editor') response.tree = response.tree.replace('42/-7', '42/-9')
      }
      return response
    }
    const task = h.call({ op: 'task', app: 'Editor', mode: 'background', goal: 'edit twice' })
    if (failure === 'new editor') assert.equal((await task).status, 'value-mismatch')
    else await assert.rejects(task, /NATIVE_ERROR|Input was not dispatched|Unexpected observation target/)
    assert.equal(writes, 1)
    assert.equal(h.d.calls.filter(c => c.method === 'getState').length,
      ['throw', 'refused'].includes(failure) ? 1 : 2)
  }
})

test('fail closed on absent tool, unavailable approval and remote target', async () => {
  const h = harness()
  const op = { op: 'act', app: 'Fixture', plan: 'click 100 200', mode: 'background' }
  delete h.services.userQuestions
  assert.equal((await h.call(op)).reason, 'ACCESS_DENIED')
  h.listeners['agent/turn-stopping']({ agent: h.agent })
  await assert.rejects(h.call(op, { host: {} }), /local/)
  assert.equal((await h.call(op, { toolStep: { declares: () => false } })).reason, 'CUA_MISSING')
  h.listeners['agent/turn-stopping']({ agent: h.agent })
  h.entries.delete('cua_run_code')
  await assert.rejects(h.call(op, { concludeTurn: undefined }), /电脑操作已停止/)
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
  assert.equal((await h.call({ ...args, frame: second.frame, reuseMs: 500 })).reason, 'DESKTOP_LOCKED')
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

test('Windows save guidance refers to the document value and never promises disk persistence', async () => {
  const h = harness()
  h.d.caps.platform = 'windows'
  h.d.caps.keyboard = ['window']
  h.d.tree = '- [42/7] Document valueWritable=true "Editor" = "Text"'
  for (const expected of ['unchanged-after-shortcut', 'repeat-blocked']) {
    const r = await h.call({ op: 'act', app: 'Editor', mode: 'background', plan: 'key ctrl+s' })
    assert.equal(r.saveReadback, expected)
    const { guidance } = JSON.parse(h.tool.output.render({}, r)[0].text)
    assert.match(guidance, /Disk persistence is not independently proven/)
    assert.doesNotMatch(guidance, /paragraphs/)
  }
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

for (const raw of [false, true]) {
  test((raw ? 'direct' : 'program') + ' unavailable desktop stops before fallback, scoped to one agent turn', async () => {
    for (const op of ['status', 'apps', 'windows', 'observe']) {
      for (const reason of ['missing', 'hidden', 'failed', 'locked', 'unknown', 'inaccessible']) {
        const h = harness({ raw })
        let ends = 0
        const overrides = { concludeTurn() { ends++ } }
        if (reason === 'missing') h.entries.delete(raw ? 'cua' : 'cua_run_code')
        if (reason === 'hidden') overrides.toolStep = { declares: () => false }
        if (reason === 'failed') h.d.call = async () => { throw new Error('private detail') }
        if (reason === 'locked') h.d.caps.sessionLocked = true
        if (reason === 'unknown') delete h.d.caps.sessionLocked
        if (reason === 'inaccessible') h.d.caps.permissions = { accessibility: false }
        const args = ['observe', 'windows'].includes(op) ? { op, app: 'Fixture' } : { op }
        const value = await h.call(args, overrides)
        assert.equal(value.status, 'blocked')
        assert.equal(ends, 1)
        assert.equal(value.metrics.dispatched, 0)
        assert.ok(h.d.calls.every(c => c.method === 'getCapabilities'))
        const message = h.tool.output.render({}, value)[0].text
        assert.match(message, /电脑操作已停止/)
        assert.doesNotMatch(message, /private detail|Inspect before retrying/)
        const next = { name: 'another_tool', agent: h.agent }
        assert.match(h.listeners.guard(next), /禁止/)
        const gate = h.listeners['tools/pre-execute']
        assert.equal(gate(next, () => assert.fail()).kind, 'deny')
        assert.equal(gate({ agent: {} }, () => 'allowed'), 'allowed')
        h.listeners['agent/turn-stopping']({ agent: {} })
        assert.ok(h.listeners.guard(next))
        h.listeners['agent/turn-stopping']({ agent: h.agent })
        assert.equal(h.listeners.guard(next), undefined)
      }
    }
  })
}

test('cancelled turn cleanup, PTC initialization and selector errors do not leave a veto', async () => {
  const h = harness()
  const exec = { agent: h.agent }
  h.entries.set('run_code', { name: 'run_code' })
  h.entries.delete('cua_run_code')
  assert.equal((await h.call({ op: 'status' }, { parent: {} })).status, 'ptc')
  assert.equal(h.listeners.guard(exec), undefined)
  await h.call({ op: 'status' })
  assert.ok(h.listeners.guard(exec))
  h.listeners['agent/status']({ ...exec, status: 'idle' })
  assert.equal(h.listeners.guard(exec), undefined)
  h.entries.set('cua_run_code', { name: 'cua_run_code' })
  h.d.windows.push({ windowId: 'other', isOnScreen: true })
  assert.equal((await h.call({ op: 'observe', app: 'Fixture' })).status, 'select-window')
  assert.equal(h.listeners.guard(exec), undefined)
})

test('preview identifies empty planner stops without authorizing a retry', async () => {
  for (const stopReason of ['done', 'refresh']) {
    const h = harness({ planner: async function* () { yield output(stopReason + '\n'); yield finish } })
    const value = await h.call({ op: 'task', app: 'Fixture', goal: 'Prepare the draft', mode: 'preview' })
    assert.equal(value.status, 'preview')
    assert.equal(value.stopReason, stopReason)
    assert.deepEqual(value.trace, [])
    assert.equal(value.metrics.dispatched, 0)
    const feedback = JSON.parse(h.tool.output.render({}, value)[0].text).guidance
    assert.match(feedback, /No steps planned/)
    assert.ok(feedback.includes(stopReason))
    assert.doesNotMatch(feedback, /pass mode=/)
  }
})

test('observation timing counts prefetch, retry, expansion and capture separately without window data', async () => {
  for (const raw of [true, false]) {
    const h = harness({ raw })
    const forward = h.d.call
    let calls = 0
    h.d.call = async (method, params, signal) => {
      if (method === 'getState' && ++calls === 1) throw Error('AXError')
      const value = await forward(method, params, signal)
      return method === 'getState' ? { ...value, truncated: calls === 2 } : value
    }
    const { metrics } = await h.call({ op: 'observe', app: 'Fixture', vision: true })
    assert.equal(metrics.axCalls, 3)
    assert.equal(metrics.expandedCalls, 1)
    assert.equal(metrics.retries, 1)
    assert.ok(metrics.retryMs >= 60)
    assert.ok(metrics.expandedMs <= metrics.axMs)
    assert.ok(metrics.observeMs + 0.1 >= metrics.axMs + metrics.retryMs + metrics.screenshotMs + metrics.summarizeMs)
    assert.ok(metrics.observeMs + metrics.connectMs <= metrics.totalMs + 0.1)
    assert.ok(Object.values(metrics).every(n => n === null || Number.isFinite(n)))
  }
})

test('one program round trip for a preview, but a live task reads only after approval', async () => {
  const opts = { planner: async function* () { yield output('find Increment\ndone\n'); yield finish } }
  const request = { op: 'task', app: 'Fixture', goal: 'Increment exactly once' }
  const preview = harness(opts)
  const result = await preview.call(request)
  assert.equal(result.metrics.axCalls, 1)
  assert.ok(Number.isFinite(result.metrics.axToolMs))
  assert.equal(preview.programs.length, 1)
  assert.equal(result.metrics.dispatched, 0)
  const live = harness(opts)
  delete live.services.userQuestions
  assert.equal((await live.call({ ...request, mode: 'background' })).reason, 'ACCESS_DENIED')
  assert.ok(!live.d.calls.some(c => c.method === 'getState'))
})

for (const raw of [false, true]) {
  test('large preview hints save a traversal without retaining the old tree, raw=' + raw, async t => {
    let offset = 0
    const now = performance.now.bind(performance)
    t.mock.method(performance, 'now', () => now() + offset)
    const sizes = []
    const h = harness({ raw, planner: async function* () { yield output('done'); yield finish } })
    const forward = h.d.call
    h.d.call = async (method, params, signal) => {
      const state = await forward(method, params, signal)
      if (method !== 'getState') return state
      sizes.push(params.maxElements)
      return { ...state, windowId: params.windowId, truncated: params.maxElements < 4000 }
    }
    const args = { op: 'task', app: 'Fixture', goal: 'Review the visible fields' }
    const one = await h.call(args)
    assert.equal(one.metrics.axCalls, 2)
    assert.equal(one.metrics.expandedCalls, 1)
    offset += 20000
    h.d.tree += '\nUpdated label'
    const two = await h.call(args)
    assert.equal(two.metrics.axCalls, 1)
    assert.equal(two.metrics.expandedCalls, 1)
    assert.match(two.tree, /Updated label/)
    assert.notEqual(one.frame, two.frame)
    offset += 15000
    assert.equal((await h.call(args)).metrics.axCalls, 2)
    h.d.windows.push({ windowId: 'other', isOnScreen: true })
    assert.equal((await h.call(args)).status, 'select-window')
    const other = await h.call({ ...args, windowId: 'other' })
    assert.equal(other.metrics.axCalls, 2)
    assert.deepEqual(sizes, [1200, 4000, 4000, 1200, 4000, 1200, 4000])
  })
}

for (const raw of [true, false]) {
  test('adaptive tasks add pixels only when needed and honor scoped reads, raw=' + raw, async () => {
    const h = harness({ raw, planner: async function* () { yield output('done\n'); yield finish } })
    h.d.caps.methods.push('screenshot')
    const request = { op: 'task', app: 'Fixture', goal: 'Review the current selection' }
    const check = async (options, count, auto) => {
      const res = await h.call({ ...request, ...options })
      assert.equal(res.metrics.dispatched, 0)
      assert.equal(res.metrics.screenshotCalls, count)
      assert.equal(res.metrics.autoScreenshots, auto)
      assert.equal(h.requests.at(-1).messages[0].content.length, 1 + count)
      return res
    }
    await check({}, 0, 0)
    await check({ vision: true }, 1, 0)
    h.d.tree = '- [1] AXWindow "Fixture"\n- [2] AXButton subrole=AXCloseButton\n- AXStaticText = "Fixture" selection=[0,0]'
    await check({}, 1, 1)
    await check({ vision: false }, 0, 0)
    await check({ query: 'AXWindow' }, 0, 0)
    assert.equal((await check({ screenOnly: true }, 1, 0)).metrics.axCalls, 0)
    assert.equal((await h.call({ op: 'observe', app: 'Fixture' })).metrics.screenshotCalls, 0)
    h.d.tree = '- [1] AXCanvas\n- [2] AXSecureTextField focused'
    await check({}, 0, 0)
    h.d.tree = '- [1] AXCanvas\n- [2] AXButton "Home"'
    await check({}, 1, 1)
    h.d.caps.permissions = { screenRecording: false }
    await check({}, 0, 0)
  })
}

test('auto switches back from pixels to AX on the next model round', async () => {
  const h = harness({ planner: async function* ({ messages }) {
    yield output(messages[0].content.length === 2 ? 'click 200 300\nrefresh\n' : 'done\n')
    yield finish
  } })
  h.d.caps.methods.push('screenshot')
  h.d.tree = '- AXWindow "Board"'
  const call = h.d.call
  h.d.call = async (method, params, signal) => {
    if (method === 'click') h.d.tree = '- [1] AXButton "Close"'
    return call(method, params, signal)
  }
  const res = await h.call({ op: 'task', app: 'Fixture', goal: 'Inspect the marker', mode: 'background' })
  assert.deepEqual(h.requests.map(r => r.messages[0].content.length), [2, 1])
  assert.equal(res.metrics.dispatched, 1)
  assert.equal(res.metrics.rounds, 2)
  assert.equal(h.questions.length, 2)
})

test('a cached single invoke hands risk review back to the host before dispatch', async () => {
  for (const raw of [false, true]) {
    const h = harness({ raw })
    h.d.tree += '\n- [4] AXButton "移到废纸篓"'
    const { frame } = await h.call({ op: 'observe', app: 'Fixture' })
    const result = await h.call({ op: 'act', app: 'Fixture', mode: 'background', windowId: 'main',
      frame, reuseMs: 500, plan: 'invoke 4' })
    assert.equal(result.metrics.dispatched, 1)
    assert.equal(h.questions.length, 1)
    const [q] = h.questions
    assert.equal(q.intent.kind, 'approval')
    assert.equal(q.intent.remember, undefined)
    assert.equal(q.options[0].label, q.intent.reject)
    assert.match(q.question, /删除.*\nFixture.*main\n.*移到废纸篓/)
    assert.equal(h.d.calls.filter(c => c.method === 'invoke').length, 1)
  }
})

test('only an explicit fresh answer authorizes a step, even when approval UI fails', async () => {
  for (const failure of ['stale', 'closing', 'mixed', 'custom', 'duplicate', 'empty', 'wrong']) {
    const h = harness()
    const ids = []
    h.services.userQuestions.ask = async ({ questions: [q] }) => {
      ids.push(q.id)
      const answer = { id: q.id, selected: [q.intent.approve] }
      if (ids.length === 1) return { answers: [answer] }
      if (failure === 'closing') throw Error('Dialog closed')
      if (failure === 'stale') answer.id = ids[0]
      if (failure === 'mixed') answer.selected.push(q.intent.reject)
      if (failure === 'custom') answer.custom = 'yes'
      if (failure === 'empty') return undefined
      if (failure === 'wrong') answer.selected = ['Allow always']
      return { answers: failure === 'duplicate' ? [answer, answer] : [answer] }
    }
    const r = await h.call({ op: 'act', app: 'Fixture', mode: 'background', plan: 'key delete\nkey delete\nfind Increment' })
    assert.equal(new Set(ids).size, 2)
    assert.equal(r.reason, 'ACCESS_DENIED')
    assert.equal(r.metrics.dispatched, 1)
    assert.match(h.listeners.guard({ agent: h.agent }), /已停止/)
    assert.deepEqual(h.d.calls.filter(c => h.d.caps.methods.includes(c.method)).map(c => c.method), ['pressKey'])
  }
})

test('review excludes editable contents and a late answer after cancellation sends nothing', async () => {
  const h = harness()
  h.d.tree += '\n- [7] AXTextField valueWritable=true "Password" = "existing private value"'
  const stop = new AbortController()
  let question
  h.services.userQuestions.ask = async ({ questions: [q] }) => {
    question = q
    stop.abort()
    return { answers: [{ id: q.id, selected: [q.intent.approve] }] }
  }
  await assert.rejects(h.call({ op: 'act', app: 'Fixture', mode: 'background',
    plan: 'set 7 new private value' }, { signal: stop.signal }), /abort/i)
  assert.ok(question)
  assert.doesNotMatch(JSON.stringify(question), /private value/)
  assert.equal(h.d.calls.filter(c => c.method === 'setValue').length, 0)
})

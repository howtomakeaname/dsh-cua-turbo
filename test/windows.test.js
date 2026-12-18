import assert from 'node:assert/strict'
import test from 'node:test'
import { command, grammarFor } from '../src/commands.js'
import { connect } from '../src/connection.js'
import { run } from '../src/run.js'
import { compile } from '../src/workflow.js'
import { single } from '../src/single.js'
import { windowsTree } from '../src/windows.js'
import { fixture, output, finish } from './fixture.js'

const app = 'C:\\示例 程序\\Window.exe'
const methods = ['setValue', 'invoke', 'performAction', 'click', 'typeText', 'paste', 'pressKey', 'selectText']
const scene = [
  '- [42/300] Window "窗口" patterns=["Transform", "Window"]',
  '  - [7/50/31] Text "名称"',
  '  - [7/50/-32] Edit valueWritable=true selectionWritable=true "名称" = "草稿" automationId="title" selection=[0,0] patterns=["Value", "Text"] bounds=[-80,5,80,30]',
  '  - [7/50/33] CheckBox "置顶" = "false" patterns=["Toggle"]',
  '  - [7/50/34] Button "保存" automationId="已保存" patterns=["Invoke"]',
  '    - [7/50/35] Text "保存"',
  '  - [7/50/36] Button "保存副本" helpText="保存" patterns=["Invoke"]',
].join('\n')
const edit = { op: 'apply', fields: [['名称', '项目文档']], enable: ['置顶'], submit: '保存', until: '已保存' }
const inputs = driver => driver.calls.filter(c => methods.includes(c.method))
const execute = (driver, args) => run(compile({ mode: 'background', app, timeoutMs: 5, ...args }, driver.caps.platform),
  driver, AbortSignal.timeout(5000))

function windows({ receipt = true, write = true } = {}) {
  const d = fixture()
  d.caps = { ...d.caps, platform: 'windows', keyboard: ['window'], methods: [...methods, 'findApps'] }
  d.windows[1].bounds = { x: -160, y: -80, width: 240, height: 200 }
  d.tree = scene
  const original = d.call
  d.call = async (method, params, signal) => {
    const result = await original(method, params, signal)
    if (method === 'setValue' && write) {
      d.tree = d.tree.replace('"草稿"', () => JSON.stringify(params.value)).replaceAll('/50/', '/57/')
    } else if (method === 'invoke' && params.elementId.endsWith('/33')) {
      d.tree = d.tree.replace(' = "false"', ' = "true"')
    } else if (method === 'invoke' && params.elementId.endsWith('/34') && receipt) {
      d.tree += '\n  - [7/57/100] Text "书签已保存"'
    }
    return result
  }
  return d
}

test('Windows keeps signed RuntimeIds intact and accepts no path syntax in the plan', () => {
  for (const id of ['42/213', '7/7777/-2147483648', '1/7/3/5/8']) {
    assert.equal(command('set [' + id + '] 文档').id, id)
    assert.equal(command('invoke ' + id).id, id)
  }
  for (const id of ['1//2', '1/2/', '/1/2', '1/x', '[1/2', '1/..', '4/'.repeat(150) + '1']) {
    assert.throws(() => command('click ' + id), /Invalid/)
  }
})

test('UIA preserves quoted content, maps only real roles, and does not forge rows or binary values', () => {
  const tree = windowsTree([
    '- [1/2] Edit valueWritable=true "\\u540d\\u79f0" = "true" helpText="CheckBox = \\"false\\""',
    '- [1/3] Document valueWritable=unknown = "hello\\r\\n- [9/9] Button \\"fake\\""',
    '- [1/4] CheckBox "是" = "mixed" patterns=["Toggle"]',
    '- [1/5] CheckBox "否" = "false" patterns=["Toggle"]',
  ].join('\r\n'))
  assert.equal(tree.split('\n').length, 4)
  assert.match(tree, /AXTextField valueWritable=true "名称" = "true"/)
  assert.ok(tree.includes('AXTextArea valueWritable=unknown = "hello\\r\\n- [9/9] Button'))
  assert.ok(tree.includes('AXCheckBox "是" = "mixed"'))
  assert.ok(tree.includes('AXCheckBox "否" = "0"'))
})

test('Windows selectors use an opaque app id or executable path, never a guessed PID or name', async () => {
  const calls = []
  const call = async (method, params) => {
    calls.push([method, params])
    if (method === 'getCapabilities') return { platform: 'windows', methods: [], sessionLocked: false }
    if (method === 'listApps') return [{ id: app, name: 'Example' }, { id: 'unrelated' }]
    throw new Error('APP_UNAVAILABLE')
  }
  await assert.rejects(connect({ op: 'observe', app: '12345' }, call), /Windows requires/)
  assert.equal(calls.length, 1)
  await assert.rejects(connect({ op: 'windows', app: 'Example' }, call), /exact id/)
  assert.equal(calls.at(-1)[0], 'getApp')
  assert.deepEqual(await connect({ op: 'apps', query: 'EXAM' }, call), { apps: [{ id: app, name: 'Example' }] })
  const d = windows()
  await execute(d, { op: 'observe', app: 'Org.App_123!Main' })
  assert.equal(d.calls.find(c => c.method === 'getApp').params.selector, 'Org.App_123!Main')
})

test('a misplaced final button cannot be invoked before fields or toggles', async () => {
  for (const path of [['保存书签'], ['编辑', 'Save changes'], ['提交'], ['保存(&S)'], ['发布'], ['名称'], ['置顶']]) {
    const d = windows()
    assert.throws(() => execute(d, { ...edit, path, submit: undefined }), /submit/)
    assert.equal(d.calls.length, 0)
  }
  assert.throws(() => compile({ op: 'apply', path: ['完成'], enable: ['置顶'], submit: '完成' }, 'windows'), /submit/)
  assert.equal(compile({ op: 'apply', path: ['书签', '编辑'], enable: ['置顶'], submit: '保存书签' }, 'windows').plan,
    'find 书签\nfind 编辑\ncheck 置顶\nsubmit 保存书签')
  assert.equal(compile({ op: 'apply', path: ['保存的项目'], fields: [['名称', '新项目']] }, 'windows').plan,
    'find 保存的项目\nfill 名称 = 新项目')
})

test('Windows path checks and RuntimeId examples do not change macOS workflows', () => {
  const request = { op: 'apply', path: ['应用'], fields: [['名称', '新项目']], submit: '完成' }
  const dialogs = { op: 'apply', path: request.path, submit: request.submit,
    items: [{ menu: '旧项目', fields: request.fields, until: '新项目' }] }
  for (const platform of [undefined, 'macos']) {
    assert.equal(compile(request, platform).plan, 'find 应用\nfill 名称 = 新项目\nsubmit 完成')
    assert.match(compile(dialogs, platform).plan, /^menu 旧项目\nfind 应用\nfill 名称 = 新项目\n/)
    assert.doesNotMatch(grammarFor(platform), /Windows|42\/123\/-7/)
  }
  assert.throws(() => compile(dialogs, 'windows'), /submit/)
  assert.match(grammarFor('windows'), /42\/123\/-7/)
})

test('preview and guide preserve real negative desktop offsets and never edit', async () => {
  const d = windows()
  const preview = await execute(d, { ...edit, mode: undefined })
  assert.equal(preview.status, 'preview')
  const guide = await execute(d, { ...edit, mode: 'guide' })
  assert.equal(guide.status, 'guide')
  assert.deepEqual(guide.trace[0].marker, { x: 500, y: 500 })
  assert.equal(inputs(d).length, 0)
})

test('apply re-reads changed IDs and uses the selected window and current snapshot on every write', async () => {
  const d = windows()
  const r = await execute(d, edit)
  assert.equal(r.status, 'matched')
  assert.equal(r.metrics.reads, 4)
  assert.deepEqual(inputs(d).map(({ method, params: p }) => [method, p.elementId, p.snapshotId, p.windowId]), [
    ['setValue', '7/50/-32', '1', 'main'], ['invoke', '7/57/33', '2', 'main'], ['invoke', '7/57/34', '3', 'main'],
  ])
  assert.equal((await execute(d, edit)).metrics.dispatched, 0)
  assert.equal((await execute(d, { op: 'act', plan: 'check 置顶\nexpect 置顶 = 1' })).status, 'matched')
  assert.equal(inputs(d).length, 3)
})

test('a streamed UIA command runs before the next delta and a verified receipt cancels the stream', async () => {
  const d = windows()
  let stopped = false
  d.plan = async function* ({ platform }) {
    assert.equal(platform, 'windows')
    try {
      yield output('fill 名称 = 项目')
      assert.equal(inputs(d).length, 0)
      yield output('文档\r\ncheck 置')
      assert.equal(inputs(d).length, 1)
      yield output('顶\nfind 保存\nfind 保存副本\n')
      yield finish
    } finally { stopped = true }
  }
  const r = await execute(d, { op: 'task', goal: '整理并保存测试数据', until: '已保存' })
  assert.equal(r.status, 'matched')
  assert.equal(r.metrics.dispatched, 3)
  assert.ok(stopped)
})

test('an input echo, help text and AutomationId are not save receipts, failed writes never reach Save', async () => {
  const d = windows({ receipt: false })
  const result = await execute(d, { ...edit, fields: [['名称', '已保存']] })
  assert.equal(result.status, 'unverified')
  assert.equal(result.metrics.dispatched, 3)
  const ignored = windows({ write: false })
  assert.equal((await execute(ignored, edit)).status, 'value-mismatch')
  assert.deepEqual(inputs(ignored).map(i => i.method), ['setValue'])
})

test('UIA find ignores text children, value and automation metadata, refuses disabled and duplicate titles', async () => {
  const d = windows()
  await execute(d, { op: 'act', plan: 'find 保存' })
  assert.equal(inputs(d)[0].params.elementId, '7/50/34')
  for (const text of ['已保存', '草稿', '存副', '名称']) {
    await assert.rejects(execute(d, { op: 'act', plan: 'find ' + text }), /unambiguous/)
  }
  d.tree += '\n- [7/50/37] Button disabled "保存"'
  await assert.rejects(execute(d, { op: 'act', plan: 'find 保存' }), /unambiguous/)
  await assert.rejects(execute(d, { op: 'act', plan: 'invoke 7/50/37' }), /disabled/)
  assert.equal(inputs(d).length, 1)
})

test('mixed checkboxes, unknown writes and redacted Windows controls fail closed', async () => {
  for (const row of [
    'Edit focused valueWritable=true "密码" = "hidden"',
    'Edit focused valueWritable=true "Entry" = unavailable automationId="hidden"',
    'Edit focused valueWritable=unknown automationId="hidden"',
    'Edit focused valueWritable=true "Entry" = "hidden" automationId="PasswordBox"',
  ]) {
    const d = windows()
    d.tree = '- [42/1] ' + row
    const view = await execute(d, { op: 'observe' })
    assert.ok(!view.tree.includes('hidden'))
    await assert.rejects(execute(d, { op: 'act', plan: 'type x' }), /Secure/)
    await assert.rejects(execute(d, { op: 'act', plan: 'set 42/1 x' }), /Missing/)
    assert.equal(inputs(d).length, 0)
  }
  const d = windows()
  d.tree = scene.replace('valueWritable=true', 'valueWritable=false').replace('"false"', '"mixed"')
  await assert.rejects(execute(d, { op: 'act', plan: 'check 置顶' }), /binary/)
  await assert.rejects(execute(d, { op: 'act', plan: 'set 7/50/-32 x' }), /writable/)
  await assert.rejects(execute(d, { op: 'apply', replacements: [['old', 'new']] }), /macOS-only/)
  assert.equal(inputs(d).length, 0)
})

test('Ctrl, Alt and Enter use Windows names, protected chords reject before earlier input and paste needs approval', async () => {
  const d = windows()
  for (const combo of ['win+r', 'fn+s', 'cmd+ctrl+c', 'alt+tab', 'ctrl+alt+delete']) {
    await assert.rejects(execute(d, { op: 'act', plan: 'type first\nkey ' + combo }), /Unsupported Windows/)
  }
  assert.equal(inputs(d).length, 0)
  await execute(d, { op: 'act', plan: 'key cmd+a\nkey alt+left\nkey return\nkey ctrl+s' })
  assert.deepEqual(inputs(d).map(c => [c.params.windowId, c.params.key, ...c.params.modifiers]),
    [['main', 'a', 'control'], ['main', 'left', 'alt'], ['main', 'enter'], ['main', 's', 'control']])
  d.approve = async () => false
  await assert.rejects(execute(d, { op: 'act', plan: 'paste text' }), /denied/)
  assert.ok(!inputs(d).some(c => c.method === 'paste'))
})

test('Windows menu expansion and expanded menu invokes use native IDs and exact patterns', async () => {
  const d = windows()
  d.tree = '- [42/11] Button expanded=false "更多 项目" patterns=["ExpandCollapse"]'
  await execute(d, { op: 'act', plan: 'menu 项目' })
  assert.equal(inputs(d)[0].params.action, 'ExpandCollapse.Expand')
  d.tree = '- [42/13] MenuItem "编辑" patterns=["Invoke"]'
  const { frame } = await execute(d, { op: 'observe', includeMenus: true })
  await execute(d, { op: 'act', frame, includeMenus: true, plan: 'invoke [42/13]' })
  assert.equal(inputs(d)[1].params.elementId, '42/13')
})

test('single-program approval returns the same normalized Windows frame for the host reread', async () => {
  const d = windows()
  d.tree = '- [42/33] Button "Send" patterns=["Invoke"]'
  const { frame, windowId } = await execute(d, { op: 'observe' })
  const args = { app, windowId, op: 'act', mode: 'background', plan: 'find Send' }
  const r = await single({ args, retained: 'app' }, req => d.call(req.method, req.params, AbortSignal.timeout(5000)))
  assert.ok(r.review)
  assert.equal(r.frame, frame)
  assert.equal(inputs(d).length, 0)
})

test('metadata and the children of an editable field cannot acknowledge a Windows submit', async () => {
  const d = windows({ receipt: false })
  d.tree = scene.replace('  - [7/50/33]', '\n    - [7/50/60] Text "已保存"\n  - [7/50/33]')
  const r = await execute(d, { op: 'apply', submit: '保存', until: '已保存' })
  assert.equal(r.status, 'unverified')
  assert.equal(inputs(d).length, 1)
  const w = windows()
  assert.equal((await execute(w, { op: 'watch', until: '已保存' })).status, 'timeout')
  assert.equal((await execute(w, { op: 'watch', until: '草稿' })).status, 'matched')
  assert.equal((await execute(w, { op: 'act', plan: 'expect title\nfind 保存' })).status, 'expectation-failed')
  assert.equal(inputs(w).length, 0)
})

test('sensitive children are redacted and system input stops across a foreground change', async () => {
  const d = windows()
  d.tree = '- [1/1] Edit "密码" = unavailable\n  - [1/2] Text "hidden"\n- [1/3] Text "Public"'
  const r = await execute(d, { op: 'observe' })
  assert.match(r.tree, /Public/)
  assert.doesNotMatch(r.tree, /hidden/)
  d.caps.systemInput = true
  const raw = d.call
  d.call = async (...args) => {
    const output = await raw(...args)
    return args[0] === 'pressKey' ? { ...output, foregroundChanged: true } : output
  }
  const moved = await execute(d, { op: 'act', plan: 'key tab\nkey enter', mode: 'drive' })
  assert.equal(moved.status, 'reobserve')
  assert.equal(inputs(d).length, 1)
})

test('Windows protects keyboard focus inside a redacted password subtree', async () => {
  const d = windows()
  d.tree = '- [1/1] Edit "密码" = unavailable\n  - [1/2] Group "hidden"\n' +
    '    - [1/3] Edit focused valueWritable=true "child" = "private"\n- [1/4] Text "Public"'
  const observation = await execute(d, { op: 'observe' })
  assert.doesNotMatch(observation.tree, /hidden|child|private|1\/3/)
  assert.match(observation.tree, /Public/)
  for (const plan of ['type hello', 'paste test', 'key enter']) {
    await assert.rejects(execute(d, { op: 'act', plan }), /Secure/)
  }
  assert.equal(inputs(d).length, 0)
})

test('Windows verifies an unnamed or duplicate edit by its own ID before saving', async () => {
  for (const row of [
    '- [1/1] Edit valueWritable=true = "旧值"',
    '- [1/1] Document valueWritable=true "" = "旧值"',
    '- [1/1] Edit valueWritable=true "名称" = "旧值"\n- [1/2] Edit valueWritable=true "名称" = "新值"',
  ]) {
    for (const ok of [false, true]) {
      const d = windows({ write: false })
      d.tree = row + '\n- [1/34] Button "保存"'
      const call = d.call
      d.call = async (...args) => {
        const result = await call(...args)
        if (ok && args[0] === 'setValue') d.tree = d.tree.replace('"旧值"', '"新值"')
        return result
      }
      const r = await execute(d, { op: 'act', plan: 'set 1/1 新值\nfind 保存', until: '已保存' })
      assert.equal(r.status, ok ? 'matched' : 'value-mismatch')
      assert.deepEqual(inputs(d).map(i => i.method), ok ? ['setValue', 'invoke'] : ['setValue'])
    }
  }
})

test('Windows refuses to infer an unnamed edit from a replacement control', async () => {
  const d = windows()
  d.tree = '- [7/50/-32] Edit valueWritable=true = "草稿"\n- [7/50/34] Button "保存"'
  const r = await execute(d, { op: 'act', plan: 'set 7/50/-32 新值\nfind 保存' })
  assert.equal(r.status, 'value-mismatch')
  assert.equal(inputs(d).length, 1)
})

test('a Windows observation race permits bounded reads on the same target, never a second write', async () => {
  const error = new Error('WINDOW_CHANGED: The window changed during AX observation; read fresh state')
  const d = windows()
  const call = d.call
  let reads = 0, writes = 0
  d.call = async (...args) => {
    if (args[0] === 'getState' && ++reads === 2) throw error
    if (args[0] === 'setValue') writes++
    return call(...args)
  }
  const done = await execute(d, { op: 'act', plan: 'fill 名称 = 新标题' })
  assert.equal(reads, 3)
  assert.equal(writes, 1)
  assert.equal(done.status, 'dispatched')
  d.call = async (...args) => {
    if (args[0] === 'setValue') { writes++; throw error }
    return call(...args)
  }
  await assert.rejects(execute(d, { op: 'act', plan: 'fill 名称 = 新内容' }), /WINDOW_CHANGED/)
  assert.equal(writes, 2)
  const ids = []
  await assert.rejects(connect({ op: 'observe', app, retained: 'app', windowId: '1', read: {} }, async (method, p) => {
    if (method === 'getCapabilities') return { platform: 'windows', sessionLocked: false }
    ids.push(p.windowId)
    throw error
  }), /WINDOW_CHANGED/)
  assert.deepEqual(ids, ['1', '1', '1'])
})

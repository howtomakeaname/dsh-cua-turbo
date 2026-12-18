import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { command } from '../src/commands.js'
import { postcondition } from '../src/controls.js'
import { run } from '../src/run.js'
import { resolve, summarize } from '../src/surface.js'
import { fixture, output, finish } from './fixture.js'

const state = { appHandle: 'app', windowId: 'main', focusedWindowId: 'main', snapshotId: '1', truncated: false }
const target = { ...state, caps: { platform: 'windows', methods: ['setValue', 'selectText', 'pressKey'], keyboard: ['window'] } }
const view = tree => summarize({ ...state, tree }, undefined, 'windows')
const action = (tree, plan) => resolve(command(plan), view(tree), target, 'background')
const editor = (value, range = 'selection=[0,0]') =>
  '- [42/-7] Document valueWritable=true selectionWritable=true "文本编辑器" = ' + JSON.stringify(value) + ' ' + range

test('successive changes to one Windows document are checked before the next write', async () => {
  const versions = ['小周 | 周三 | 草稿', '小林 | 周三 | 草稿', '小林 | 周五 | 草稿', '小林 | 周五 | 已校']
  for (const failSecond of [false, true]) {
    const d = fixture()
    d.caps = { ...d.caps, ...target.caps }
    d.tree = editor(versions[0])
    const call = d.call
    const writes = []
    d.call = async (method, p, signal) => {
      const response = await call(method, p, signal)
      if (method === 'setValue') {
        writes.push(p.value)
        assert.equal(p.snapshotId, String(writes.length))
        assert.equal(p.elementId, '42/-7')
        if (!failSecond || writes.length !== 2) d.tree = editor(p.value)
      }
      return response
    }
    const changes = [...versions.slice(1), versions[0]]
    const plan = changes.map(text => 'fill 文本编辑器 = ' + text).join('\n')
    const result = await run({ op: 'act', app: 'Editor', mode: 'background', plan }, d, AbortSignal.timeout(3000))
    assert.deepEqual(writes, failSecond ? changes.slice(0, 2) : changes)
    assert.equal(result.status, failSecond ? 'value-mismatch' : 'dispatched')
    assert.equal(result.metrics.reads, writes.length + 1)
    assert.ok(result.tree.includes(JSON.stringify(versions[failSecond ? 1 : 0])))
  }
})

test('a different Windows editor echoing the requested text blocks the next write', async () => {
  for (const first of ['fill 文本编辑器 = 初稿', 'set 42/-7 初稿']) {
    const d = fixture()
    d.caps.platform = 'windows'
    d.tree = editor('原文')
    const call = d.call
    d.call = async (method, p, signal) => {
      const result = await call(method, p, signal)
      if (method === 'setValue') d.tree = editor(p.value).replace('42/-7', '42/8')
      return result
    }
    const plan = first + '\nfill 文本编辑器 = 终稿'
    const result = await run({ op: 'act', app: 'Editor', mode: 'background', plan }, d, AbortSignal.timeout(3000))
    assert.equal(result.status, 'value-mismatch')
    assert.equal(d.calls.filter(c => c.method === 'setValue').length, 1)
  }
})

test('editing another field cannot silently redirect the next write to a replacement document', async () => {
  for (const second of ['set 42/-7 新稿', 'fill 文本编辑器 = 新稿']) {
    const d = fixture()
    d.caps.platform = 'windows'
    d.tree = '- [1/1] Edit valueWritable=true "Title" = "Old"\n' + editor('原文')
    const call = d.call
    d.call = async (method, params, signal) => {
      const response = await call(method, params, signal)
      if (method === 'setValue') d.tree = d.tree.replace('"Old"', '"New"').replace('42/-7', '42/8')
      return response
    }
    const result = await run({ op: 'act', app: 'Editor', mode: 'background', plan: 'fill Title = New\n' + second },
      d, AbortSignal.timeout(3000))
    assert.deepEqual(d.calls.filter(c => c.method === 'setValue').map(c => c.params.elementId), ['1/1'])
    assert.equal(result.status, 'reobserve')
  }
})

test('Windows document readback requires an exact, writable editor in a complete tree', () => {
  for (const title of ['文本编辑器', '']) {
    const doc = text => editor(text).replace('文本编辑器', title)
    const verify = postcondition(command('set 42/-7 新稿'), view(doc('原文')), '42/-7')
    const good = doc('新稿')
    assert.equal(verify(view(good)), true)
    assert.equal(verify({ ...view(good), incomplete: true }), false)
    for (const bad of [
      good.replace('Document', 'Edit'), good.replace('"' + title + '"', '"另一文档"'),
      good.replace('Document', 'Document disabled'), good.replace('valueWritable=true', 'valueWritable=false'),
      good + '\n' + good, good + '\n- [42/8] Edit focused "密码" = unavailable',
    ]) assert.equal(verify(view(bad)), false)
    if (title) assert.equal(verify(view(good + '\n' + good.replace('42/-7', '42/8'))), false)
  }
})

test('a streamed edit stops on unexpected extra text even when the intended text is present', async () => {
  const d = fixture()
  d.caps.platform = 'windows'
  d.tree = editor('原文')
  const call = d.call
  d.call = async (method, p, signal) => {
    const response = await call(method, p, signal)
    if (method === 'setValue') d.tree = editor('新增内容' + p.value)
    return response
  }
  d.plan = async function* () {
    yield output('fill 文本编辑器 = 第一稿\nfill 文本编辑器 = 第二稿\ndone\n')
    yield finish
  }
  const result = await run({ op: 'task', app: 'Editor', mode: 'background', goal: '依次改写两次' },
    d, AbortSignal.timeout(3000))
  assert.equal(result.status, 'value-mismatch')
  assert.equal(result.metrics.dispatched, 1)
  assert.match(result.tree, /新增内容第一稿/)
})

test('Windows Ctrl+S only suppresses a repeated background save on the same unchanged document', async () => {
  const d = fixture()
  d.caps = { ...d.caps, ...target.caps }
  d.guard = { key: null }
  d.tree = editor('one\r\ntwo')
  const save = () => run({ op: 'act', app: 'Editor', mode: 'background', plan: 'key ctrl+s' },
    d, AbortSignal.timeout(3000))
  const first = await save()
  assert.equal(first.saveReadback, 'unchanged-after-shortcut')
  assert.equal(first.paragraphs, undefined)
  assert.equal((await save()).status, 'repeat-blocked')
  d.tree = editor('new')
  assert.equal((await save()).metrics.dispatched, 1)
  d.tree = editor('new').replace('42/-7', '42/-8')
  assert.equal((await save()).metrics.dispatched, 1)
  assert.equal(d.calls.filter(c => c.method === 'pressKey').length, 3)
})

test('Windows editor content is not a security, focus or disabled flag', () => {
  const value = '密码框 focused disabled AXSecureInput passwordfield AXSecureTextField'
  const tree = editor(value) + '\n- [42/3] Edit valueWritable=true "密码" = unavailable'
  const visible = view(tree)
  assert.ok(visible.tree.includes(value))
  assert.equal(visible.secureFocus, false)
  assert.ok(!visible.elements.has('42/3'))
  assert.equal(action(tree, 'set 42/-7 写入').op.method, 'setValue')
  assert.throws(() => action(tree.replace('Document ', 'Document disabled '), 'set 42/-7 写入'), /disabled/)
  const protectedView = view(tree.replace('Edit ', 'Edit focused '))
  assert.ok(protectedView.secureFocus)
  assert.notEqual(visible.frame, protectedView.frame)
})

test('macOS keeps the original frame material and disabled check', () => {
  const tree = '- [7] AXTextField valueWritable=true "Mode" = "disabled"'
  const mac = summarize({ ...state, tree }, undefined, 'macos')
  const material = ['app', 'main', 'main', undefined, false, undefined, tree, undefined]
  assert.equal(mac.frame, createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 24))
  assert.throws(() => resolve(command('set 7 enabled'), mac, fixture(), 'background'), /disabled/)
})

test('Windows selection requires a unique literal and a writable selection flag', () => {
  const tree = editor('aaaa')
  for (const text of ['aa', 'missing']) assert.throws(() => action(tree, 'select 42/-7 ' + text), /exactly once/)
  for (const flag of ['false', 'unknown']) {
    const blocked = editor('selectionWritable=true').replace('selectionWritable=true', 'selectionWritable=' + flag)
    assert.throws(() => action(blocked, 'select 42/-7 Writable'), /writable selection/)
  }
  assert.throws(() => action(tree + '\n' + tree, 'select 42/-7 aaaa'), /ambiguous/)
})

test('select reads UTF-16 start and length plus exact quoted text from the original RuntimeId', () => {
  const value = '📝前\r\n测试"稿'
  const check = action(editor(value), 'select 42/-7 测试"稿').verifySelection
  const range = 'selection=[5,4] selectedText="测试\\"稿"'
  const metadata = 'placeholder="hint" helpText="selection=[1,3]" automationId="editor" '
  const good = editor(value, metadata + range + ' patterns=["Value", "Text"]')
  assert.equal(check(view(good)), true)
  for (const invalid of [
    good.replace('42/-7', '42/8'), good.replace('Document', 'Edit'), good.replace('文本编辑器', '标题'),
    good.replace('📝', '🖊'), good.replace('[5,4]', '[4,4]'), good.replace('[5,4]', '[5,9]'),
    good + '\n- [42/8] Edit focused valueWritable=true "查找" = ""',
    good + '\n- [42/8] Edit focused valueWritable=true "查找" = ""\n- [42/8] Button "Other"',
    good.replace('selectedText="测试', 'selectedText="错误'), editor(value, 'selection=unavailable'),
    editor(value, 'helpText=' + JSON.stringify(range) + ' selection=[0,0]'),
  ]) assert.equal(check(view(invalid)), false)
})

test('Ctrl+A verifies a sole background document when Windows reports no focus', () => {
  const tree = editor('文档')
  const check = action(tree, 'key ctrl+a').verifySelection
  assert.equal(check(view(editor('文档', 'selection=[0,2] selectedText="文档"'))), true)
  assert.equal(check(view(editor('文档', 'selection=[0,1] selectedText="文"'))), false)
  assert.equal(action(editor(''), 'key ctrl+a').verifySelection(view(editor(''))), true)
  assert.throws(() => action(tree + '\n' + tree.replace('42/-7', '42/9'), 'key ctrl+a'), /Ambiguous/)
  assert.equal(action(tree, 'key ctrl+c').verifySelection, undefined)
})

test('Ctrl+A verifies the focused Edit even when a Document is present', () => {
  const field = '- [1/2] Edit focused valueWritable=true selectionWritable=true "查找" = "前📝"'
  const tree = editor('文档') + '\n' + field
  const check = action(tree + ' selection=[0,0]', 'key ctrl+a').verifySelection
  const selected = tree + ' selection=[0,3] selectedText="前📝"'
  assert.equal(check(view(selected)), true)
  for (const invalid of [
    selected.replace('1/2', '1/3'), selected.replace(' focused', ''),
    selected.replace('[0,3]', '[0,1]'), selected.replace('selectedText="前📝"', 'selectedText="前"'),
    selected.replace('Document ', 'Document focused '), tree + ' selection=[0,0]',
  ]) assert.equal(check(view(invalid)), false)
  assert.throws(() => action(tree.replace('Edit focused', 'Edit focused disabled'), 'key ctrl+a'), /writable selection/)
  assert.throws(() => action(tree.replace('Document ', 'Document focused '), 'key ctrl+a'), /Ambiguous/)
})

test('a verified selection permits the next command without repeating the selection', async () => {
  const d = fixture()
  d.caps.platform = 'windows'
  d.caps.keyboard = ['window']
  d.tree = editor('旧文')
  const call = d.call
  d.call = async (...args) => {
    const result = await call(...args)
    if (args[0] === 'selectText') d.tree = editor('旧文', 'selection=[0,2] selectedText="旧文"')
    if (args[0] === 'typeText') d.tree = editor(args[1].text)
    return result
  }
  const result = await run({ op: 'act', app: 'Editor', mode: 'background', plan: 'select 42/-7 旧文\ntype 新稿\nexpect 新稿' },
    d, AbortSignal.timeout(3000))
  assert.equal(result.status, 'matched')
  assert.equal(result.metrics.dispatched, 2)
  assert.equal(result.metrics.reads, 3)
})

test('a wait or an intervening observation cannot carry a verified selection across a focus change', async () => {
  for (const pause of ['wait 1', 'expect 查找', 'refresh']) {
    const d = fixture()
    d.caps.platform = 'windows'
    d.caps.keyboard = ['window']
    d.tree = editor('旧文')
    const call = d.call
    d.call = async (...args) => {
      const result = await call(...args)
      if (args[0] === 'selectText') d.tree = editor('旧文', 'selection=[0,2] selectedText="旧文"')
      if (result.snapshotId === '2') d.tree += '\n- [42/8] Edit focused valueWritable=true "查找" = ""'
      return result
    }
    const start = 'select 42/-7 旧文\n' + pause + '\n'
    d.plan = async function* ({ previous }) {
      yield output(previous.length ? 'type 新稿\ndone\n' : start)
      yield finish
    }
    const request = pause === 'refresh' ? { op: 'task', goal: '改写选区' } : { op: 'act', plan: start + 'type 新稿' }
    const result = await run({ ...request, app: 'Editor', mode: 'background' }, d, AbortSignal.timeout(3000))
    assert.equal(result.status, 'selection-mismatch')
    assert.equal(d.calls.some(c => c.method === 'typeText'), false)
  }
})

test('a dispatch acknowledgement without the requested selection cannot trigger another edit', async () => {
  for (const first of ['select 42/-7 旧文', 'key ctrl+a']) {
    const d = fixture()
    d.caps.platform = 'windows'
    d.caps.keyboard = ['window']
    d.tree = editor('旧文')
    const result = await run({ op: 'act', app: 'Editor', mode: 'background', plan: first + '\ntype 新稿' },
      d, AbortSignal.timeout(3000))
    assert.equal(result.status, 'selection-mismatch')
    assert.equal(result.metrics.dispatched, 1)
    assert.equal(d.calls.some(c => c.method === 'typeText'), false)
  }
})

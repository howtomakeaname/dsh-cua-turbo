import test from 'node:test'
import assert from 'node:assert/strict'
import { metrics, run } from '../src/run.js'
import { createActions } from '../src/realtime/actions.js'
import { fixture } from './fixture.js'

function setup(earlyButton) {
  const driver = fixture(), sent = [], stats = metrics(), controller = new AbortController()
  const actions = createActions({
    target: { app: 'Example', windowId: 'main', mode: 'background' },
    signal: controller.signal, send: msg => sent.push(msg), feedback() {}, stats, earlyButton,
    execute: (args, signal, stats) => run(args, driver, signal, stats),
  })
  return { actions, driver, sent, stats, controller }
}
const item = (id, args, name = 'apply_1') => ({ call_id: id, name, arguments: JSON.stringify(args) })
const status = message => message.items.map(i => JSON.parse(i.content[0].text).status)

test('no action before speech, from stale tools, from malformed plans or from replays', async () => {
  const { actions, driver, sent } = setup()
  const input = { button: 'Increment' }
  await actions.accept([item('a', input)])
  actions.speech()
  actions.committed()
  await actions.accept([item('a', input), item('b', { ...input, app: 'Other' }),
    item('c', { path: ['Increment\nfind Send'] }), item('d', input, 'apply_0')])
  assert.equal(driver.calls.length, 0)
  assert.deepEqual(status(sent.at(-1)), ['rejected', 'rejected', 'rejected'])
  await actions.accept([item('e', input), item('f', {}, 'inspect_1')])
  assert.deepEqual(status(sent.at(-1)), ['dispatched', 'observed'])
  await actions.accept([item('e', input)])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 1)
})

test('one tool can wait for a delayed screen and continue in silence without another utterance', async () => {
  const { actions, driver, sent } = setup()
  actions.speech()
  actions.committed()
  setTimeout(() => { driver.tree += '\nReady now' }, 35)
  await actions.accept([item('a', { until: 'Ready now' }, 'wait_1')])
  assert.deepEqual(status(sent.at(-1)), ['matched'])
  await actions.accept([item('b', { button: 'Increment', until: 'Count 1' })])
  assert.deepEqual(status(sent.at(-1)), ['matched'])
})

test('interrupt in readback blocks save, discards the old batch and permits a corrected command', async () => {
  const { actions, driver, sent, stats } = setup()
  const render = value => { driver.tree = '- [1] AXTextField valueWritable=true "名称" = "' + value + '"\n- [2] AXButton "保存"' }
  render('初稿')
  const call = driver.call, values = []
  let first = true
  driver.call = async (method, params, signal) => {
    const result = await call(method, params, signal)
    if (method === 'setValue') {
      values.push(params.value)
      render(params.value)
    }
    if (first && method === 'getState' && values.length) { first = false; actions.speech() }
    if (method === 'invoke') driver.tree += '\n保存完成'
    return result
  }
  const edit = value => ({ fields: [{ label: '名称', value }], button: '保存', until: '保存完成' })
  actions.speech()
  actions.committed()
  await actions.accept([item('a', edit('松鼠')), item('b', edit('松鼠'))])
  assert.deepEqual(status(sent.at(-1)), ['interrupted', 'interrupted'])
  assert.equal(sent[0].type, 'session.update')
  render('初稿')
  await actions.accept([item('late', edit('松鼠'))])
  actions.committed()
  await actions.accept([item('c', edit('松树'), 'apply_2')])
  assert.deepEqual(values, ['松鼠', '松树'])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 1)
  assert.equal(stats.dispatched, 3)
  assert.deepEqual(status(sent.at(-1)), ['matched'])
  assert.ok(!JSON.stringify(actions.turns).includes('松树'))
})

test('manual takeover latches until resume and fresh speech, approval denials stop a whole batch', async () => {
  const { actions, driver, sent } = setup()
  actions.pause(true)
  actions.speech()
  actions.committed()
  await actions.accept([item('a', { button: 'Increment' }, 'apply_2')])
  actions.pause(false)
  await actions.accept([item('b', { button: 'Increment' }, 'apply_3')])
  assert.equal(driver.calls.length, 0)
  actions.speech()
  actions.committed()
  driver.approve = async () => false
  await actions.accept([item('c', { button: 'Send' }, 'apply_3'), item('d', { button: 'Increment' }, 'apply_3')])
  assert.deepEqual(status(sent.at(-1)), ['failed-check-window', 'interrupted'])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 0)
})

test('a new utterance revokes late calls even when the desktop was idle', async () => {
  const { actions, driver, sent } = setup()
  actions.speech()
  const original = actions.accept([item('old', { button: 'Increment' })])
  assert.equal(driver.calls.length, 0)
  actions.speech()
  await original
  actions.committed()
  await actions.accept([item('late', { button: 'Increment' })])
  assert.equal(driver.calls.length, 0)
  actions.speech()
  const pending = actions.accept([item('fresh', { button: 'Increment' }, 'apply_3')])
  assert.equal(driver.calls.length, 0)
  actions.committed()
  await pending
  assert.deepEqual(status(sent.at(-1)), ['dispatched'])
})

test('a complete navigation call may open a visible view before the utterance ends', async () => {
  const { actions, driver } = setup()
  driver.tree = '- [1] AXButton "查看详情"'
  actions.speech()
  await actions.accept([item('open', { button: '查看详情' })])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 1)
})

test('a completed correction can replace only the exact interrupted wait once', async () => {
  const { actions, driver, sent } = setup()
  driver.tree = '- AXButton disabled "草稿"\n- [2] AXButton "归档"'
  const text = '改一下，不要点草稿了，直接点归档。'
  actions.speech()
  actions.committed()
  assert.equal(actions.correction(text), undefined)
  const waiting = actions.accept([item('1', { until: '草稿可用' }, 'wait_1')])
  actions.interrupt()
  actions.speech()
  await waiting
  actions.committed()
  for (const wrong of ['直接点归档', '不要点别的，直接点归档', text + '先等等', '别点草稿，点草稿']) {
    assert.equal(actions.correction(wrong), undefined)
  }
  await actions.correction(text)
  assert.equal(actions.turns.at(-1).source, 'local-correction')
  assert.equal(actions.correction(text), undefined)
  await actions.accept([item('2', { button: '归档' }, 'apply_2')])
  assert.deepEqual(status(sent.at(-1)), ['interrupted'])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 1)
})

test('early navigation requires a local title, a full first clause twice and a unique button', async () => {
  const title = '展开详情', first = '现在点击展开详情，然后', second = first + '告诉我内容'
  for (const name of ['确认', '打开支付', '删除', '打开\n发送']) assert.throws(() => setup(name))
  const off = setup()
  off.actions.speech()
  for (const text of [first, second]) assert.equal(off.actions.earlyNavigation(text), undefined)
  const { actions, driver, sent } = setup(title)
  driver.tree = '- [1] AXButton "展开详情"\n- [2] AXButton "返回"'
  actions.speech()
  for (const text of ['现在点击展开', '现在点击展开详情，然后先别动', first, first,
    '现在点击展开详情并保存，然后', second, '不要' + first, first]) {
    assert.equal(actions.earlyNavigation(text), undefined)
  }
  assert.equal(driver.calls.length, 0)
  await actions.earlyNavigation(second)
  assert.equal(actions.turns[0].source, 'local-navigation')
  assert.equal(sent.length, 0)
  actions.committed()
  await actions.accept([item('a', { button: title }), item('b', { path: ['详情'], button: '返回' })])
  assert.deepEqual(status(sent.at(-1)), ['dispatched', 'already-attempted'])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 1)
  await actions.accept([item('c', { button: '返回' })])
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 2)
  actions.speech()
  driver.tree = '- [1] AXButton "展开详情"\n- [2] AXButton "展开详情"'
  actions.earlyNavigation(first)
  await actions.earlyNavigation(second)
  assert.equal(actions.turns.at(-1).status, 'failed-check-window')
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 2)
})

test('takeover and a changed partial both discard early navigation candidates', async () => {
  const { actions, driver } = setup('查看详情')
  driver.tree = '- [1] AXButton "查看详情"'
  const first = '现在点击查看详情，然后'
  actions.speech()
  actions.earlyNavigation(first)
  actions.pause(true)
  assert.equal(actions.earlyNavigation(first + '解释'), undefined)
  actions.pause(false)
  actions.speech()
  assert.equal(actions.earlyNavigation(first + '解释'), undefined)
  assert.equal(actions.earlyNavigation('现在点击查看其他，然后解释'), undefined)
  assert.equal(actions.earlyNavigation(first + '解释结果'), undefined)
  actions.committed()
  assert.equal(actions.earlyNavigation(first + '解释结果给我'), undefined)
  assert.equal(driver.calls.length, 0)
})

test('Seed point formats are bounded and unambiguous even when both coordinates arrive as x', async () => {
  const clicks = []
  const actions = createActions({ target: {}, signal: new AbortController().signal, send() {}, feedback() {},
    stats: metrics(), screen: { enabled: true, click(args) { clicks.push(args); return { status: 'preview' } } } })
  const send = (args, n) => {
    actions.speech()
    return actions.accept([item(String(n), { label: '目录', ...args }, 'click_' + n)])
  }
  let n = 0
  for (const args of [{ x: '214 331' }, { point: '214 327' }, { x: '501', y: '332' }, { x: 500, y: 1000 }]) {
    await send(args, ++n)
  }
  for (const args of [{ x: '-1 0' }, { point: '300 300', y: 520 }, { x: true, y: false }, { x: null, y: 4 },
    { point: '1001 40' }, { point: '1 2 3' }, { point: '0 0', pid: 5 }, { x: 12.2, y: 34 }, { point: '0 0\n' }]) {
    await send(args, ++n)
  }
  assert.deepEqual(clicks.map(({ x, y }) => [x, y]), [[214, 331], [214, 327], [501, 332], [500, 1000]])
})

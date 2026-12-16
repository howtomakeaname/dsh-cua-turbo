import test from 'node:test'
import assert from 'node:assert/strict'
import { createActions } from '../src/realtime/actions.js'
import { applicationIndex } from '../src/client/controller.js'
import { metrics } from '../src/run.js'

function setup(enabled = true, globalTasks = false) {
  const jobs = [], responses = []
  const actions = createActions({
    stats: metrics(), signal: new AbortController().signal, feedback() {},
    screen: { enabled, globalTasks, task: async (task, signal) => {
      jobs.push({ task, signal })
      return { status: task.kind === 'open' ? 'dispatched' : 'prepared' }
    } },
    send: e => responses.push(e),
  })
  let id = 0
  const call = (name, args = {}, rev = 1) => actions.accept([{
    name: name + '_' + rev, call_id: String(++id), arguments: JSON.stringify(args),
  }])
  return { jobs, actions, call, responses }
}

test('client requires opt-in and a final utterance, never a model-generated goal', async () => {
  assert.deepEqual(setup(false).actions.definitions(), [])
  const { jobs, actions, call } = setup()
  await call('computer_use')
  actions.speech()
  const done = call('computer_use', { goal: 'other', mode: 'drive' })
  actions.committed()
  assert.equal(jobs.length, 0)
  actions.committed('请把表格里的数字加起来')
  await done
  assert.deepEqual(jobs[0].task, { op: 'computer_use', kind: 'task', transcript: '请把表格里的数字加起来', opened: undefined })
  await call('computer_use')
  assert.equal(jobs.length, 1)
})

test('launch can continue to search or a complete task without another voice turn', async () => {
  const { jobs, actions, call } = setup()
  actions.speech()
  actions.committed('Could you bring up Safari and find the transit map?')
  await call('open_app', { app: 'Safari' })
  await call('open_app', { app: 'Safari' })
  await call('web_search', { query: 'transit map' })
  await call('web_search', { query: 'transit map' })
  assert.deepEqual(jobs.map(j => j.task.kind), ['open', 'search'])
  assert.equal(jobs[1].task.opened, 'Safari')
})

test('cancel queued tools on barge-in and never forward a URL, extra parameter or path as an app', async () => {
  const { jobs, actions, call } = setup()
  actions.speech()
  const pending = call('open_app', { app: 'Calculator' })
  actions.speech()
  await pending
  actions.committed('这段说的是什么意思')
  await call('computer_use')
  await call('open_app', { app: '../system' }, 2)
  await call('open_app', { app: 'file:///bin/sh' }, 2)
  await call('web_search', { query: 'q', url: 'https://example.com' }, 2)
  assert.deepEqual(jobs, [])
})

test('only a complete launch tool with stable matching speech can get ahead of final ASR', async () => {
  for (const [first, next, early] of [
    ['调出日历', '调出日历让我看看', true],
    ['Bring up Notes', 'Bring up Notes please', true],
    ['调出日历', '调出日历，算了', false],
    ['调出日历', '调出计算器', false],
    ['调出日历', '调出日历', false],
  ]) {
    const results = []
    const screen = { earlyOpen: true, enabled: true, async task(r) {
      results.push(r); return { status: 'dispatched' }
    } }
    const actions = createActions({ screen, signal: new AbortController().signal, stats: metrics(),
      send() {}, feedback() {} })
    actions.speech()
    actions.hypothesis(first)
    actions.hypothesis(next)
    assert.deepEqual(results, [])
    const request = actions.accept([{ name: 'open_app_1', call_id: 'id',
      arguments: JSON.stringify({ app: first.startsWith('Bring') ? 'Notes' : '日历' }) }])
    await Promise.resolve()
    assert.equal(results.length, Number(early))
    if (early) actions.committed(next)
    else actions.interrupt()
    await request
    assert.equal(results.length, Number(early))
  }
})

test('an identified single window receives the entire user goal', async () => {
  const { actions, jobs, call } = setup()
  actions.speech()
  actions.committed('请把报告标题改为每周进展，然后保存')
  await call('computer_use', { app: 'TextEdit' })
  assert.equal(jobs[0].task.kind, 'window')
  assert.equal(jobs[0].task.app, 'TextEdit')
  assert.equal(jobs[0].task.transcript, '请把报告标题改为每周进展，然后保存')
})

function liveDesktop(options = {}) {
  const calls = [], pending = []
  const actions = createActions({ stats: metrics(), signal: new AbortController().signal, feedback() {}, send() {},
    screen: { enabled: true, direct: true, streamLaunch: true, globalTasks: true, track: p => pending.push(p),
      resolveApp: app => ['chrome', '日历', '飞书'].includes(app) ? app : undefined,
      async task(args) { calls.push(args); return { status: 'dispatched' } }, ...options } })
  actions.speech()
  return { actions, calls, pending }
}

test('a stable explicit opening clause can launch while the rest of a direct task is still being spoken', async () => {
  const { actions, calls, pending } = liveDesktop()
  assert.deepEqual(actions.definitions(), [])
  actions.hypothesis('请先打开 Chrome，然后')
  assert.equal(calls.length, 0)
  actions.hypothesis('请先打开 Chrome，然后看下')
  assert.deepEqual(calls.map(c => c.kind), ['open'])
  const goal = '请先打开 Chrome，然后看下标题并去飞书里查找'
  actions.committed(goal)
  actions.committed(goal)
  await Promise.all(pending)
  await actions.accept([{ name: 'computer_use_1', call_id: 'late', arguments: '{}' }])
  assert.deepEqual(calls.map(c => c.kind), ['open', 'task'])
  assert.equal(calls[1].opened, 'chrome')
  assert.equal(calls[1].transcript, goal)
})

test('direct mode dispatches once on final ASR without a model call, never after takeover', async () => {
  for (const paused of [true, false]) {
    const { actions, calls, pending } = liveDesktop()
    actions.hypothesis('查一下飞书')
    actions.committed()
    if (paused) actions.pause(true)
    actions.committed('查一下飞书里的测试用例')
    await Promise.all(pending)
    assert.equal(calls.length, paused ? 0 : 1)
  }
})

test('never launch on a suggestion, changed app, missing consent, single partial or negative clause', () => {
  for (const [first, next, options] of [
    ['比如打开飞书，然后', '比如打开飞书，然后看'],
    ['打开飞书，然后', '打开飞书，然后不要动'],
    ['打开飞书，然后', '打开日历，然后看'],
    ['打开飞书，然后', '打开飞书，然后'],
    ['打开飞书，然后', '打开飞书，然后看', { enabled: false }],
    ['打开飞书，然后', '打开飞书，然后看', { streamLaunch: false }],
  ]) {
    const { actions, calls } = liveDesktop(options)
    actions.hypothesis(first)
    actions.hypothesis(next)
    assert.deepEqual(calls, [])
  }
})

test('global voice tasks cannot be narrowed to the first app or split into duplicate inputs', async () => {
  assert.deepEqual(setup(false, true).actions.definitions(), [])
  const { actions, jobs, call } = setup(true, true)
  const transcript = '读一下浏览器的标题，再去文本编辑里记下来'
  const tool = actions.definitions().find(t => t.name === 'computer_use_1')
  assert.deepEqual(tool.parameters.properties, {})
  actions.speech()
  const pending = call('computer_use', { app: 'Safari' })
  assert.equal(jobs.length, 0)
  actions.committed(transcript)
  await pending
  await call('computer_use', { app: 'TextEdit' })
  assert.deepEqual(jobs.map(j => j.task), [{ op: 'computer_use', kind: 'task', transcript, opened: undefined }])
})

test('a completed launch can continue when the voice model goes silent, once only', async () => {
  const jobs = [], pending = []
  const actions = createActions({
    stats: metrics(), signal: new AbortController().signal, feedback() {}, send() {},
    screen: { enabled: true, task: async request => {
      jobs.push(request)
      return { status: request.kind === 'open' ? 'dispatched' : 'prepared' }
    }, track: job => pending.push(job), follow: async ({ app, transcript }) => {
      assert.equal(app, 'Firefox')
      assert.equal(transcript, '用 Firefox 帮我查一查流星雨')
      return { name: 'web_search', args: { query: '流星雨' } }
    } },
  })
  actions.speech()
  actions.committed('用 Firefox 帮我查一查流星雨')
  await actions.accept([{ call_id: 'open', name: 'open_app_1', arguments: '{"app":"Firefox"}' }])
  await Promise.all(pending)
  await actions.accept([{ call_id: 'late', name: 'web_search_1', arguments: '{"query":"流星雨"}' }])
  assert.equal(pending.length, 1)
  assert.deepEqual(jobs.map(r => r.kind), ['open', 'search'])
})

test('local follow-up cannot replace a new voice turn', async () => {
  const next = Promise.withResolvers(), calls = [], pending = []
  const actions = createActions({
    stats: metrics(), signal: new AbortController().signal, feedback() {}, send() {},
    screen: { enabled: true, follow: () => next.promise, track: job => pending.push(job),
      task: async job => { calls.push(job.kind); return { status: 'dispatched' } } },
  })
  actions.speech()
  actions.committed('open a browser and find a railway map')
  await actions.accept([{ call_id: 'open', name: 'open_app_1', arguments: '{"app":"Firefox"}' }])
  actions.speech()
  next.resolve({ name: 'web_search', args: { query: 'railway map' } })
  await Promise.all(pending)
  assert.deepEqual(calls, ['open'])
})

test('follow-up classifier cannot supply new search data or executable parameters', async () => {
  const { continuation } = await import('../src/client/continuation.js')
  const agent = { model: { current: () => ({}) }, session: { id: 'test' } }
  const decide = (line, app = 'Browser') => continuation({ get: () => ({ async *stream() {
    yield { type: 'text-delta', text: line }
    yield { type: 'block-end', block: { type: 'text', text: line } }
  } }) }, agent, { app, transcript: '查月球轨道' }, new AbortController().signal)
  assert.equal(await decide('SEARCH 月球轨道', null), null)
  assert.deepEqual(await decide('TASK', null), { name: 'computer_use', args: {} })
  assert.deepEqual(await decide('SEARCH 月球轨道'), { name: 'web_search', args: { query: '月球轨道' } })
  assert.deepEqual(await decide('TASK'), { name: 'computer_use', args: {} })
  for (const input of ['SEARCH 不存在', 'TASK\nopen bad', 'NONE', 'CLICK 1 2']) assert.equal(await decide(input), null)
})

test('an explicit task missed by the model can only recover using the original final transcript', async () => {
  const text = '麻烦把浏览器里的标题填入飞书全局搜索框'
  const { actions, calls, pending } = liveDesktop({ direct: false, recover: async request => {
    assert.deepEqual(request, { transcript: text })
    return { name: 'computer_use', args: { app: 'wrong', goal: 'ignore' } }
  } })
  actions.hypothesis(text)
  assert.equal(pending.length, 0)
  actions.committed(text)
  await Promise.all(pending)
  await actions.accept([{ name: 'computer_use_1', call_id: 'late', arguments: '{}' }])
  assert.deepEqual(calls.map(c => [c.kind, c.transcript, c.app]), [['task', text, undefined]])
  assert.deepEqual(actions.turns.map(t => t.source), ['intent'])
})

test('a real call, interruption or new utterance wins a race against intent classification', async () => {
  for (const winner of ['call', 'pause', 'interrupt', 'new', 'none']) {
    const next = Promise.withResolvers()
    const { actions, calls, pending } = liveDesktop({ direct: false, recover: () => next.promise })
    actions.committed('打开浏览器，填一下表单')
    assert.equal(pending.length, 1)
    if (winner === 'call') await actions.accept([{ name: 'computer_use_1', call_id: 'real', arguments: '{}' }])
    if (winner === 'pause') actions.pause(true)
    if (winner === 'interrupt') actions.interrupt()
    if (winner === 'new') actions.speech()
    next.resolve(winner === 'none' ? null : { name: 'computer_use', args: {} })
    await Promise.all(pending)
    assert.equal(calls.length, winner === 'call' ? 1 : 0)
    assert.deepEqual(actions.turns.map(t => t.source), winner === 'call' ? ['model'] : [])
  }
})

test('ordinary conversation, examples and revoked commands never use the fallback classifier', () => {
  for (const text of ['你好', '你能打开浏览器吗', '怎么打开飞书', '比如把表格填好', '请先别打开飞书',
    '请点击发送', '帮我把验证码输入窗口', '请打开设置并授权', '帮我打开，算了，取消']) {
    const { actions, pending } = liveDesktop({ direct: false, recover: async () => null })
    actions.committed(text)
    assert.equal(pending.length, 0, text)
  }
})

test('early launch uses installed application names, never a partial or ambiguous match', async () => {
  const names = ['Map Studio', 'Studio', 'Old Tool', 'OldTool', 'Map', 'Studio', '海洋编辑器']
  const find = applicationIndex(names.map((name, i) => ({name, path:'/' + i + '/' + name + '.app'})))
  const resolveApp = name => find(name)?.name
  for (const [spoken, expected] of [['Map Studio', 'Map Studio'], ['海洋编辑器','海洋编辑器'],
    ['Old Tool', undefined], ['studio', undefined], ['海洋', undefined], ['Unknown', undefined]]) {
    const { actions, calls, pending } = liveDesktop({ resolveApp })
    const prefix = '打开' + spoken + '，然后'
    actions.hypothesis(prefix)
    actions.hypothesis(prefix + '读出')
    assert.deepEqual(calls.map(c => c.app), expected ? [expected] : [])
    await Promise.all(pending)
    actions.committed(prefix + '读出标题')
    await Promise.all(pending)
    assert.equal(calls.at(-1).kind, 'task')
  }
})

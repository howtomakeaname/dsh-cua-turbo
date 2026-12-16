import assert from 'node:assert/strict'
import test from 'node:test'
import { lookupPlan, lookupScope, planLookup } from '../src/client/lookup.js'

const goal = '请从 Chrome（进程号 123，窗口 45）的目录读取第九节标题，填入飞书（进程 234 主窗口 67）全局搜索框'
const read = '["section","9",false,"",""]'
const plan = (text, json = read) => lookupPlan(lookupScope(text), text, json)

test('lookup binds applications and IDs from user speech only', () => {
  assert.deepEqual(plan(goal), {
    source: { selector: '123', window: '45', bundle: 'com.google.Chrome' },
    dest: { selector: '234', window: '67', bundle: 'com.electron.lark' },
    kind: 'section', key: '9', navigate: false, prefix: '', suffix: '',
  })
  assert.equal(lookupScope('介绍一下飞书'), undefined)
  assert.equal(lookupScope('把 Safari 和 Chrome 的标题填入飞书搜索框'), undefined)
  assert.equal(lookupScope('把 Chrome 窗口 12 的标题填入飞书搜索框'), undefined)
  assert.equal(plan(goal, '["literal","第九节",false,"",""]'), undefined)
  assert.equal(plan(goal, '["page","",false,"",""]'), undefined)
  assert.equal(plan(goal.replace('填入', '不要填入')), undefined)
  for (const bad of [read + ' go', '["open","9",false,"",""]', '["section","9",false,"other",""]',
    '["section","9",true,"",""]', '["section","9.2",false,"",""]', '["section","9",false,"","","456"]']) {
    assert.equal(plan(goal, bad), undefined, bad)
  }
  assert.equal(plan(goal.replace('九', '第二十')), undefined)
  assert.equal(plan(goal.replace('九', '二十一'), read.replace('"9"', '"21"')).key, '21')
  assert.equal(plan(goal.replace('九', '9.1'), read.replace('"9"', '"9.1"')).key, '9.1')
  assert.equal(plan(goal + '，点击章节', read.replace('false', 'true')).navigate, true)
  assert.equal(plan(goal + '，替换搜索框中的旧查询词').replace, true)
  assert.equal(plan(goal + '，不要替换搜索框中的旧查询词'), undefined)
})

test('page and literal routes cannot invent query terms', () => {
  const title = '把 Safari 的网页标题前面加上 Tech，填进飞书搜索框'
  assert.equal(plan(title, '["page","",false,"Tech",""]').prefix, 'Tech')
  assert.equal(plan(title, '["page","",false,"Injected",""]'), undefined)
  const literal = '在飞书全局搜索框填入 Blue River'
  assert.equal(plan(literal, '["literal","Blue River",false,"",""]').key, 'Blue River')
  assert.equal(plan(literal, '["literal","River Blue",false,"",""]'), undefined)
})

test('a general request skips the classifier, malformed or revised plans do not run', async () => {
  let calls = 0, output = read
  const ctx = { get: () => ({ async *stream() {
    calls++
    yield { type: 'text-delta', text: read }
    yield { type: 'block-end', block: { type: 'text', text: output } }
  } }) }
  const agent = { model: { current: () => ({}) }, session: { id: 'local' } }
  const check = text => planLookup(ctx, agent, text, new AbortController().signal)
  assert.equal(await check('把段落改成蓝色'), undefined)
  assert.equal(calls, 0)
  assert.equal((await check(goal)).key, '9')
  output = 'NONE'
  assert.equal(await check(goal), undefined)
})

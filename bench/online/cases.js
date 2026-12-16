export const suites = {
  apps: ['writer', 'settings', 'bookmarks'],
  stream: ['form', 'prefs', 'lookup', 'route'],
  mixed: ['form', 'prefs', 'keep', 'review'],
  release: ['form', 'prefs', 'lookup', 'route', 'keep', 'review'],
  macro: ['lookup'],
  macroPulse: ['lookup'],
  long: ['images', 'game2048'],
}

export function trial(task, i, suite = 'stream') {
  const title = 'Delta ' + (37 + i * 7)
  const owner = ['Ivy', 'Mina', 'Noah', 'Alex', 'Evan'][i % 5]
  const query = 'R' + (913 - i * 11)
  const reference = 'LK' + (4802 + i * 163)
  const cases = {
    form: [`把 Title 设为「${title}」，Owner 设为「${owner}」，保存草稿。`, 'Draft saved'],
    prefs: ['关闭 Email alerts，打开 Sound，保持 Compact layout 原样，应用设置。', 'Preferences applied'],
    keep: ['确保 Email alerts 关闭、Sound 开启，已正确的项和 Compact layout 都不要动，点击 Apply。', 'Preferences applied'],
    review: ['点击 Show reference，只取 Current 编号（不要用 Previous），完整填到 Reference 字段，点击 Record，不能选 Record copy。', 'Reference recorded'],
    lookup: [`在 SKU 中查询 ${query}，从新出现的两个相近结果中选择 ${query}-B。`, 'Item selected'],
    route: ['显示当前 reference，读取界面新出现的编号，把完整编号原样填入 Reference 字段，点击 Record。', 'Reference recorded'],
  }
  if (suite !== 'stream') {
    cases.form[0] = cases.form[0].replace('保存草稿', '点击 Save draft')
    cases.prefs[0] = cases.prefs[0].replace('应用设置', '点击 Apply')
  }
  const [goal, until] = cases[task]
  return { task, suite, alternate: i % 2 === 1, title, owner, query, reference, goal, until }
}

export function prompt({ goal, until, suite, query }, app, group) {
  const rules = group === 'builtin'
    ? '仅使用 cua_run_code。可将多步写在一个程序内。直接 var a=await cua.getApp(应用选择器), w=await a.getWindow((await a.getWindows()).find(x=>x.isOnScreen&&x.title==="Desk Tasks").windowId); inspect(await w.getAccessibilityTree())。复用 w，以最新 ID 字符串调用 await w.invoke(id) 和 await w.setValue(id,值)。'
    : suite !== 'stream'
      ? '仅使用 cua_flow，传 app、mode=background 和 until。已知标签优先 op=act，plan 换行分隔，用 fill 标签 = 值、check 标签、uncheck 标签、find 标签（触发按钮）。需要读取动态信息时用 op=task 加 goal、rounds=4，省略 plan。'
      : '仅使用 cua_flow。直接用 {"op":"task","app":"应用选择器","mode":"background","goal":"简短完整操作目标","rounds":4,"until":"验收文字"}，仅传这六项。'
  return `请在唯一可见的 Desk Tasks 测试窗口完成本地操作。应用选择器为 ${app} 。${goal}验收文字为「${until}」。${rules}仅在这个应用后台操作，只读控件树并用控件操作，禁止其他应用、系统输入、文件、网络或外部命令。表单使用设置值。不要重复已成功的动作。读回验收文字后只回答 DONE，无法完成时只回答 BLOCKED。`
}

/** A release-suite lookup rewritten as a two-step macro. */
export function macroPrompt(spec, app, pulse = false) {
  const { goal, until, query } = spec
  const steps = [
    { id: 'search', when: 'SKU', do: `fill SKU = ${query}\nfind Search`, expect: 'Two matches', timeoutMs: 5000 },
    { id: 'pick', when: `Pick ${query}-B`, do: `find Pick ${query}-B`, expect: 'Item selected', timeoutMs: 5000 },
  ]
  const call = JSON.stringify({ op: 'macro', app, mode: 'background', goal, steps, ...(pulse ? { pulse: true } : {}) })
  return `请在唯一可见的 Desk Tasks 测试窗口完成本地操作。应用选择器为 ${app} 。${goal}验收文字为「${until}」。仅使用 cua_flow，一次调用 op=macro：${call}。仅在这个应用后台操作，只读控件树并用控件操作，禁止其他应用、系统输入、文件、网络或外部命令。读回验收文字后只回答 DONE，无法完成时只回答 BLOCKED。`
}

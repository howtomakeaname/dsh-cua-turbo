// Compile bounded, declarative requests into the same reviewed action language.
// No value supplied in a field or label may introduce another instruction.
const labels = description => ({ type: 'array', items: { type: 'string' }, description })
const pairs = description => ({ type: 'array', items: { type: 'array', items: { type: 'string' } }, description })
export const workflowOptions = {
  items: { type: 'array', minItems: 1, maxItems: 6,
    description: 'apply repeated dialogs in one window, with shared path and submit. Each item has menu plus fields and until for writes, or just menu with shared read for inspections.',
    items: { type: 'object', required: ['menu'], additionalProperties: false, properties: {
      menu: { type: 'string' }, fields: pairs('Exact label and new value pairs.'),
      until: { type: 'string', description: 'New visible result after closing, e.g. new item name.' },
    } } },
  read: labels('apply items only. Read these exact text field labels in each dialog, then submit Cancel. Returns collected values.'),
  menu: { type: 'string', description: 'apply only. Open a unique popup/menu button containing this item name.' },
  path: labels('apply only. Invoke unique labels in order, for example a settings page or menu command.'),
  fields: pairs('apply only. Exact [field label, value] pairs. Read back each write.'),
  enable: labels('apply only. Checkbox labels to turn on.'),
  disable: labels('apply only. Checkbox labels to turn off.'),
  submit: { type: 'string', description: 'apply only. Final button label. Use until for independent receipt text.' },
  replacements: pairs('apply only. Plain-text document [exact old line, new line] pairs. Select all, preserve other lines, verify and save with Cmd+S after approval.'),
}

const clean = text => {
  if (typeof text !== 'string' || !text.trim() || /[\x00-\x1f\x7f\u2028\u2029]/u.test(text)) {
    throw new Error('Expected one non-empty literal line')
  }
  return text
}
const list = value => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 32) throw new Error('Expected a list of up to 32 items')
  return value
}
const entries = pairs => list(pairs).map(pair => {
  if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Expected a pair of literal strings')
  return pair.map(clean)
})

// Models sometimes return a single before/after document pair. Keep its
// positional meaning: unordered line substitutions could edit a different file.
function documentStep(replacements) {
  const first = list(replacements)[0]
  if (replacements.length === 1 && Array.isArray(first) && first.length === 2 &&
      first.every(s => typeof s === 'string' && s.includes('\n'))) {
    const [before, after] = first.map(text => text.split(/\r?\n/).map(clean))
    if (before.length !== after.length) throw new Error('Whole document replacement must preserve line count')
    return 'replace-document ' + JSON.stringify(before.map((line, i) => [line, after[i]]))
  }
  return 'replace-lines ' + JSON.stringify(entries(replacements))
}

function dialogs(items, path, submit, read) {
  if (!list(items).length || items.length > 6 || !list(path).length) throw new Error('Use 1..6 items and a shared path')
  const button = clean(submit).trim()
  const labels = list(read).map(name => clean(name).trim())
  if (read !== undefined && (!labels.length || new Set(labels).size !== labels.length ||
    !/^(cancel|取消)$/i.test(button))) throw new Error('Reading dialogs requires unique fields and Cancel or 取消')
  const names = new Set(), receipts = new Set()
  return items.flatMap(item => {
    if (!item || Object.keys(item).some(k => !['menu', 'fields', 'until'].includes(k))) throw new Error('Invalid dialog item')
    const name = clean(item.menu).trim()
    if (names.has(name.toLowerCase())) throw new Error('Duplicate menu')
    names.add(name.toLowerCase())
    let receipt = null
    if (labels.length) {
      if (item.fields !== undefined || item.until !== undefined) throw new Error('Cannot mix dialog reads and writes')
    } else {
      receipt = clean(item.until).trim()
      if (!list(item.fields).length || receipts.has(receipt.toLowerCase())) throw new Error('Each update needs fields and a distinct receipt')
      receipts.add(receipt.toLowerCase())
    }
    const plan = compile({ op: 'apply', menu: name, path, fields: item.fields }).plan
    return [plan, ...labels.map(label => 'read-field ' + label), 'end-dialog ' + JSON.stringify([button, receipt])]
  }).join('\n')
}

export function compile(args) {
  if (args?.op !== 'apply') return args
  const { menu, path, fields, enable, disable, submit, replacements, items, read, ...base } = args
  if (Object.keys(base).some(k => !['op', 'app', 'windowId', 'mode', 'frame', 'query', 'until', 'timeoutMs'].includes(k)) ||
      base.mode === 'drive') throw new Error('Use apply with labels or replacements and background or preview mode')
  if (items !== undefined) {
    if ([menu, fields, enable, disable, replacements, base.until].some(value => value !== undefined)) {
      throw new Error('Use only items, path, submit and optional read for repeated dialogs')
    }
    return { ...base, op: 'act', plan: dialogs(items, path, submit, read) }
  }
  if (read !== undefined) throw new Error('Use read with items')
  const lines = []
  const targets = new Set()
  const unique = label => {
    const name = clean(label).trim()
    if (targets.has(name) || name.includes(' = ')) throw new Error('Duplicate or ambiguous field name')
    targets.add(name)
    return name
  }
  if (menu !== undefined) lines.push('menu ' + clean(menu))
  for (const label of list(path)) lines.push('find ' + clean(label))
  for (const [label, value] of entries(fields)) lines.push('fill ' + unique(label) + ' = ' + value)
  for (const label of list(enable)) lines.push('check ' + unique(label))
  for (const label of list(disable)) lines.push('uncheck ' + unique(label))
  if (submit !== undefined) lines.push('submit ' + clean(submit))
  if (replacements !== undefined) {
    if (lines.length) throw new Error('Document replacement must be the only workflow')
    lines.push('key cmd+a', documentStep(replacements), 'key cmd+s')
  }
  return { ...base, op: 'act', plan: lines.join('\n') }
}

// Local form macros are an optimization, never a guessed parse. Strip only a
// closed set of trailing scope restatements, then require the entire sentence
// to match the single edit+save template. Anything with a condition, negation,
// extra clause or punctuation inside the label/value falls back to the planner.
const scopeTails = [
  /(?:[，,。;；\s]+)(?:只|仅)(?:操作|改|修改|动|看)?(?:这个|当前|此)?窗口(?:即可)?[。！!]?$/u,
  /(?:[，,。;；\s]+)(?:只|仅)(?:改|修改|动)(?:这|此)?(?:一|1)?项[。！!]?$/u,
  /(?:[，,。;；\s]+)(?:其余|其他)(?:字段|内容|选项)?(?:都)?(?:保持)?不变[。！!]?$/u,
  /(?:[，,。;；\s]+)(?:其他|其余)(?:窗口)?(?:不要|别)(?:改|动|操作)[。！!]?$/u,
]

function normalizeFormSentence(goal) {
  if (typeof goal !== 'string' || /[\x00-\x1f\x7f\u2028\u2029]/u.test(goal)) return
  let text = goal.trim()
  for (let changed = true; changed;) {
    changed = false
    for (const tail of scopeTails) {
      const next = text.replace(tail, '').trim()
      if (next !== text) { text = next; changed = true }
    }
  }
  return text.replace(/[。！!]+$/u, '').trim()
}

export function formGoal(goal) {
  const sentence = normalizeFormSentence(goal)
  if (!sentence) return
  const match = /^(?:请\s*)?(?:把|将)([\p{L}\p{N}_.-]{1,48}?)(?:改为|改成)([\p{L}\p{N}_.-]{1,128}?)\s*(?:[，,]\s*)?然后\s*(?:点击\s*)?保存$/u.exec(sentence)
  if (!match) return
  const [, label, value] = match.map(s => s.trim())
  // This fast path is an optimization, never a sentence parser. Reject any
  // negation, condition, scope qualifier or additional clause; the planner can
  // still handle those goals with full context. Restricting to one literal
  // token also avoids treating English clauses (e.g. "Alice if you can") as values.
  const guard = /别|勿|莫|不要|不用|无需|不得|不能|若|要是|如果|假如|除非|否则|只|仅|其余|其他|并且|而且|同时|然后|改为|改成|取消|不保存|再把|再改|再点击/u
  if (!label || !value || guard.test(label + value) ||
      /^(?:if|unless|not|no|only|else|then|and|or|but|except|save|cancel)$/i.test(label) ||
      /^(?:if|unless|not|no|only|else|then|and|or|but|except|save|cancel)$/i.test(value)) return
  if (/\s/.test(label + value)) return
  return [{ op: 'fill', name: label, text: value }, { op: 'save', name: '保存' }]
}

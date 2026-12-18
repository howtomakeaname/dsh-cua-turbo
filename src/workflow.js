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
  path: labels('apply only. Optional navigation BEFORE edits. Omit on a visible form. Do not put fields, checkboxes or the final button here.'),
  fields: pairs('apply only. Exact [field label, value] pairs. Read back each write.'),
  enable: labels('apply only. Checkbox labels to turn on.'),
  disable: labels('apply only. Checkbox labels to turn off.'),
  submit: { type: 'string', description: 'apply only. Exact final button title, e.g. Save. Invoked once after all edits. Use until for independent receipt text.' },
  replacements: pairs('macOS apply only. Plain-text document [exact old line, new line] pairs. Select all, preserve other lines, verify and save with Cmd+S after approval.'),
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

// A misplaced submit in path would dispatch before the very first edit.
// Reject the ambiguous request before any UI calls. Do not infer permission
// to rearrange a save, submit or publish action supplied as navigation.
const finalAction = /^(?:save(?: changes| bookmark| file)?|submit|publish|send|apply|保存(?:书签|更改|修改|文件)?|提交|发布|发送|应用)(?:\s*\(&?[a-z]\))?$/iu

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

function dialogs(items, path, submit, read, platform) {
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
    const plan = compile({ op: 'apply', menu: name, path, fields: item.fields }, platform).plan
    return [plan, ...labels.map(label => 'read-field ' + label), 'end-dialog ' + JSON.stringify([button, receipt])]
  }).join('\n')
}

export function compile(args, platform) {
  if (args?.op !== 'apply') return args
  const { menu, path, fields, enable, disable, submit, replacements, items, read, ...base } = args
  if (Object.keys(base).some(k => !['op', 'app', 'windowId', 'mode', 'frame', 'query', 'until', 'timeoutMs'].includes(k)) ||
      base.mode === 'drive') throw new Error('Use apply with labels or replacements and background or preview mode')
  if (items !== undefined) {
    if ([menu, fields, enable, disable, replacements, base.until].some(value => value !== undefined)) {
      throw new Error('Use only items, path, submit and optional read for repeated dialogs')
    }
    return { ...base, op: 'act', plan: dialogs(items, path, submit, read, platform) }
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
  if (platform === 'windows' && path?.some(label => {
    const name = label.trim()
    return targets.has(name) || (targets.size && finalAction.test(name)) ||
      name.toLowerCase() === submit?.trim().toLowerCase()
  })) {
    throw new Error('path runs BEFORE edits. Omit path on visible forms. Use fields, enable or disable for edits and submit for the final button. No input was sent.')
  }
  if (replacements !== undefined) {
    if (lines.length) throw new Error('Document replacement must be the only workflow')
    lines.push('key cmd+a', documentStep(replacements), 'key cmd+s')
  }
  return { ...base, op: 'act', plan: lines.join('\n') }
}

// Only accept an entire, unambiguous sentence. The button and field must both
// have exact AX titles. Never concatenate dictated text into an action plan.
export function formGoal(goal) {
  const match = /^把([\p{L}\p{N} _-]{1,48}?)改为([\p{L}\p{N} _.-]{1,128}?)[，,]?\s*然后(?:点击)?保存[。！]?$/u.exec(goal.trim())
  if (!match) return
  const [, label, value] = match.map(s => s.trim())
  if (!label || !value || /然后|改为|不要|取消|不保存/.test(label + value)) return
  return [{ op: 'fill', name: label, text: value }, { op: 'save', name: '保存' }]
}

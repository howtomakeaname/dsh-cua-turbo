// Only use a provider's structured role, quoted title and current value for rebinding.
// Never match a value, a placeholder, or an action name as the title of another field.
const control = /^\s*-?\s*\[([\w.:-]+)\]\s+AX(TextField|TextArea|CheckBox|Button)\s+((?:[\w.-]+(?:=[\w.-]+)?\s+)*)("(?:[^"\\]|\\.)+")(?: = ("(?:[^"\\]|\\.)*"))?(?=\s|$)/u

export function describe(row) {
  const m = control.exec(row)
  if (!m || /\bdisabled\b/.test(m[3])) return
  try {
    return { id: m[1], role: m[2], name: JSON.parse(m[4]), value: m[5] && JSON.parse(m[5]),
      writable: /\bvalueWritable=true\b/.test(m[3]) }
  } catch { return }
}

function unique(view, name, roles) {
  if (view.incomplete) return
  let match
  for (const row of view.elements.values()) {
    if (!row) return
    const item = describe(row)
    if (!item || item.name !== name || !roles.includes(item.role)) continue
    if (match) return
    match = item
  }
  return match
}

export function menuCommand(view, label) {
  if (view.incomplete || view.secureFocus) return
  const hits = []
  for (const row of view.elements.values()) {
    if (!row) return
    const match = /^\s*-?\s*\[([\w.:-]+)\] AXMenuItem\b[^"]*("(?:[^"\\]|\\.)+")/u.exec(row)
    if (!match) continue
    const title = JSON.parse(match[2])
    if (title === label || title.replace(/\s*\([a-z]\)$/i, '') === label) hits.push(match[1])
  }
  if (hits.length === 1) return { op: 'invoke', id: hits[0] }
}

export function readField(view, name) {
  const field = unique(view, name, ['TextField'])
  if (view.secureFocus || field?.value === undefined) throw new Error('Need one readable text field in a complete tree')
  return field.value
}

export function hasListItem(view, name) {
  const title = JSON.stringify(name)
  return view.tree.split('\n').some(row =>
    /^\s*-?\s*(?:\[[\w.:-]+\] )?AX(?:Row|StaticText|Heading|ListItem)\b/.test(row) &&
    row.startsWith(title, row.indexOf('"')))
}

export function dialogClosed(view, button, receipt, name) {
  if (view.incomplete || view.secureFocus || !view.elements.size) return false
  for (const row of view.elements.values()) {
    if (!row || (/\] AXButton\b/.test(row) && row.includes(JSON.stringify(button)))) return false
  }
  return hasListItem(view, receipt ?? name)
}

export function locate(step, view) {
  if (step.op === 'save') {
    const button = unique(view, step.name, ['Button'])
    if (!button) throw new Error('Need one exact save button in a complete tree')
    return { op: 'invoke', id: button.id }
  }
  const fill = step.op === 'fill'
  const item = unique(view, step.name, fill ? ['TextField', 'TextArea'] : ['CheckBox'])
  if (!item || (fill ? !item.writable : !['0', '1'].includes(item.value))) {
    throw new Error('Need one named writable field or binary checkbox in a complete tree')
  }
  const wanted = fill ? step.text : step.op === 'check' ? '1' : '0'
  if (item.value === wanted) return null
  return fill ? { op: 'set', id: item.id, text: wanted } : { op: 'invoke', id: item.id }
}

// A later planner ID is meaningful only in the original observation. Resolve its
// unique control again against the latest snapshot, even when the ID looks unchanged.
export function rebind(step, original, latest) {
  const item = describe(original.elements.get(step.id))
  if (!item || !unique(original, item.name, [item.role])) return
  const current = unique(latest, item.name, [item.role])
  if (!current || item.value !== current.value || item.writable !== current.writable) return
  if (step.op === 'set' ? !item.writable || !['TextField', 'TextArea'].includes(item.role) :
      !['click', 'invoke'].includes(step.op) || !['CheckBox', 'Button'].includes(item.role)) return
  return { ...step, id: current.id }
}

// Some search dialogs expose an unnamed focused editor. Bind only within
// the same window, role and ID. A substring or a nearby label is insufficient.
function focusedEditor(view, id) {
  if (view.incomplete || view.secureFocus) return
  const row = view.elements.get(id)
  const match = /^\s*-?\s*\[[\w.:-]+\] AX(TextArea|TextField)\s+([\w.= -]+?)\s+=\s+("(?:[^"\\]|\\.)*")(?=\s|$)/u.exec(row)
  if (!match || !/\bfocused\b/.test(match[2]) || !/\bvalueWritable=true\b/.test(match[2]) || /\bdisabled\b/.test(match[2])) return
  try { return { role: match[1], value: JSON.parse(match[3]) } } catch { return }
}

export function postcondition(step, view, id) {
  const item = describe(view.elements.get(id))
  if (step.op === 'set' && step.jsonValue && !item) {
    const before = focusedEditor(view, id)
    if (!before) return
    return next => {
      const after = focusedEditor(next, id)
      if (next.focused !== view.focused || after?.role !== before.role) return false
      if (after.value === step.text) return true
      // Rich search editors may surround a single line with empty blocks
      // and zero-width caret markers. Never trim visible whitespace or quotes.
      return after.role === 'TextArea' && after.value === '\u200b\n\n' + step.text + '\u200b\n'
    }
  }
  if (!item || !unique(view, item.name, [item.role])) return
  let value
  if (step.op === 'set' && ['TextField', 'TextArea'].includes(item.role)) value = step.text
  else if (item.role === 'CheckBox' && ['0', '1'].includes(item.value)) value = item.value === '1' ? '0' : '1'
  else return
  return next => unique(next, item.name, [item.role])?.value === value
}

// State predicates are deliberately narrower than substring searches.
export function checkboxMatches(view, expression) {
  const match = /^(.+) = ([01])$/.exec(expression)
  return match && unique(view, match[1], ['CheckBox'])?.value === match[2]
}

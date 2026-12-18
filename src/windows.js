// DSH's Windows provider emits UI Automation control types and RuntimeIds.
// Translate only structured fields. Keep every native ID and snapshot unchanged.
const roles = new Map(Object.entries({
  Edit: 'TextField', Document: 'TextArea', Text: 'StaticText', DataGrid: 'Table',
  TabItem: 'RadioButton subrole=AXTabButton', Hyperlink: 'Link',
}))
const native = /^([ \t]*- \[(-?\d+(?:\/-?\d+)*)\] )([A-Za-z]+)((?: (?:disabled|focused|(?:selected|expanded|valueWritable|selectionWritable)=(?:true|false|unknown)))*)((?: "(?:[^"\\]|\\.)*")?)( = (?:"(?:[^"\\]|\\.)*"|unavailable))?(?= |$)(.*)$/u
const quoted = /"(?:[^"\\]|\\.)*"/gu
const secret = /password|passcode|passwd|密码|口令|密碼|パスワード/iu
const title = /^\s*- \[[\d/-]+\] AX(\w+)(?: [\w.-]+(?:=[\w.-]+)?)* ("(?:[^"\\]|\\.)*")(?= |$)/u

export function windowsTree(tree) {
  let redactedDepth = Infinity
  return tree.split(/\r?\n/).map(line => {
    const depth = line.search(/\S/)
    if (depth < 0) return ''
    if (depth > redactedDepth) {
      // A composite password box can put keyboard focus on its inner editor.
      // Retain only the focus signal, never a child ID, title or value.
      return native.exec(line)?.[4].includes(' focused') ? 'AXSecureTextField focused' : ''
    }
    redactedDepth = Infinity
    const parts = native.exec(line)
    if (!parts) return line
    const [, prefix, , type, flags, rawName, rawValue = '', tail] = parts
    // The provider may JSON-escape non-ASCII text. Canonicalize it once so
    // label lookups and literal receipts see the same text as the user.
    const name = rawName.replace(quoted, unescapeJson)
    let value = rawValue.replace(quoted, unescapeJson)
    const extra = tail.replace(quoted, unescapeJson)
    const edit = ['Edit', 'Document', 'ComboBox'].includes(type)
    // Password edits can be ordinary writable "Edit" nodes with no readable
    // value. Keep only a focus sentinel for the shared redaction logic.
    if (edit && (value === ' = unavailable' || secret.test(name) ||
        secret.test(/ automationId=("(?:[^"\\]|\\.)*")/u.exec(extra)?.[1] ?? '') ||
        (!value && type === 'Edit'))) {
      redactedDepth = depth
      return prefix + 'AXSecureTextField' + flags
    }
    if (type === 'CheckBox' && (value === ' = "true"' || value === ' = "false"')) {
      value = value === ' = "true"' ? ' = "1"' : ' = "0"'
    }
    let role = roles.get(type) ?? type
    if (type === 'Button' && flags.includes(' expanded=') && extra.includes('"ExpandCollapse"')) role = 'MenuButton'
    return prefix + 'AX' + role + flags + name + value + extra
  }).join('\n')
}

function unescapeJson(token) {
  try { return JSON.stringify(JSON.parse(token)) } catch { return token }
}

// An unnamed editor or a repeated label cannot be safely rebound by title.
// A replacement RuntimeId is a new target, even if it echoes the expected text.
const valueRow = /^\s*- \[[\d/-]+\] AX(\w+)(?: [\w.-]+(?:=[\w.-]+)?)*(?: ("(?:[^"\\]|\\.)*"))? = ("(?:[^"\\]|\\.)*")(?= |$)/u

// A Windows document is usually one UIA Document, including all line breaks.
// Its identity belongs in the save guard, but not in macOS paragraph output.
export function windowsDocument(view) {
  if (view.incomplete || view.secureFocus) return
  let found
  for (const [id, row] of view.elements) {
    if (!row) return
    if (!/\] AXTextArea\b/.test(row.split('"', 1)[0])) continue
    const match = valueRow.exec(row)
    if (found || !match || !/\bvalueWritable=true\b/.test(row.split('"', 1)[0])) return
    found = JSON.stringify([id, match[2], match[3]])
  }
  return found
}

export function windowsValueCheck(view, id, expected) {
  const before = valueRow.exec(view.elements.get(id))
  return next => {
    if (!before || next.secureFocus || next.incomplete) return false
    const row = next.elements.get(id)
    if (!row) return false
    if (before[1] === 'TextArea') {
      const flags = row.split('"', 1)[0]
      if (/\bdisabled\b/.test(flags) || !/\bvalueWritable=true\b/.test(flags)) return false
    }
    const after = valueRow.exec(row)
    return !!after && after[1] === before[1] && after[2] === before[2] && JSON.parse(after[3]) === expected
  }
}

// DSH's Windows AccessibilityText.Format serializes UTF-16 [start,length]
// after optional quoted metadata. Do not match a fake range in that metadata.
const selectedRange = /^(?: (?:placeholder|helpText|automationId)="(?:[^"\\]|\\.)*")* selection=\[(\d+),(\d+)\](?: selectedText=("(?:[^"\\]|\\.)*"))?(?= |$)/u

const hasFocus = row => /\bfocused\b/.test(row.split('"', 1)[0])

function selectAllTarget(view) {
  const documents = [], focused = []
  for (const row of view.tree.split('\n')) {
    const match = /^\s*- \[([\d/-]+)\] AX(TextArea|TextField)\b/.exec(row)
    if (match?.[2] === 'TextArea') documents.push(match[1])
    if (hasFocus(row)) focused.push(match?.[1])
  }
  // A focused Edit (e.g. a search box) takes precedence over the document.
  // Only a sole document can be inferred when a background window omits focus.
  if (focused.length === 1) return focused[0]
  if (focused.length || documents.length > 1) throw new Error('Ambiguous Windows target for Ctrl+A')
  return documents[0]
}

function selectable(view, id) {
  if (view.secureFocus || view.incomplete) return
  const row = view.elements.get(id)
  if (!row) return
  const flags = row.split('"', 1)[0]
  if (/\bdisabled\b/.test(flags) || !/\bselectionWritable=true\b/.test(flags)) return
  return valueRow.exec(row)
}

// Verify against a fresh snapshot before allowing subsequent keyboard input.
export function windowsSelectionCheck(view, step) {
  const all = step.op === 'key' && step.key === 'a' && step.mods.length === 1 && step.mods[0] === 'control'
  if (!all && step.op !== 'select') return
  const id = all ? selectAllTarget(view) : step.id
  if (!id) return
  const before = selectable(view, id)
  if (!before) throw new Error('Windows selection needs one readable control with a writable selection')
  const requireFocus = all && hasFocus(before.input)
  const value = JSON.parse(before[3])
  const text = all ? value : step.text
  const start = value.indexOf(text)
  if (!all && (!text || start < 0 || value.lastIndexOf(text) !== start)) {
    throw new Error('Selection text must occur exactly once in the Windows control')
  }
  return next => {
    const after = selectable(next, id)
    if (!after || after[1] !== before[1] || after[2] !== before[2] || after[3] !== before[3]) return false
    if (requireFocus && !hasFocus(after.input)) return false
    // An editor may retain a selection while a different input gains focus.
    for (const [other, row] of next.elements) {
      if (!row || (other !== id && hasFocus(row))) return false
    }
    const range = selectedRange.exec(after.input.slice(after[0].length))
    return !!range && Number(range[1]) === start && Number(range[2]) === text.length &&
      (range[3] ?? '""') === JSON.stringify(text)
  }
}

// Do not invoke a control on a partial name, an edit value, help text, or a
// pattern/automation ID. UIA may expose the same title on a button and its text.
export function windowsMatch(row, step) {
  const hit = title.exec(row)
  if (!hit) return false
  const [, role, label] = hit
  if (step.op === 'menu') {
    return role === 'MenuButton' && JSON.parse(label).toLowerCase().includes(step.text.toLowerCase())
  }
  return /^(Button|CheckBox|MenuButton|RadioButton|MenuItem|ListItem|TreeItem|Link)$/.test(role) &&
    JSON.parse(label).toLowerCase() === step.text.toLowerCase()
}

// A Windows UIA tree includes a lot of non-visible metadata. An automationId,
// a pattern, and the value echoed by an editor are not success receipts.
export function windowsContains(tree, expected, independent = false) {
  const term = expected.toLowerCase()
  let editorDepth = Infinity
  for (const row of tree.split('\n')) {
    const depth = row.search(/\S/)
    if (depth < 0 || depth > editorDepth) continue
    editorDepth = Infinity
    if (independent && /^\s*- \[[\d/-]+\] AX(TextField|TextArea|ComboBox)\b/.test(row)) {
      editorDepth = depth
      continue
    }
    const match = title.exec(row)
    if (match && JSON.parse(match[2]).toLowerCase().includes(term)) return true
    if (!independent) {
      const value = /^ = ("(?:[^"\\]|\\.)*")/u.exec(match ? row.slice(match[0].length) :
        row.replace(/^\s*- \[[\d/-]+\] AX\w+(?: [\w.-]+(?:=[\w.-]+)?)*/, ''))
      if (value && JSON.parse(value[1]).toLowerCase().includes(term)) return true
    }
  }
  return false
}

export function windowsStep(step) {
  if (step.changes) throw new Error('Windows requires a named writable field. Paragraph replacement is macOS-only.')
  if (step.op !== 'key') return step
  const mods = step.mods.map(m => m === 'command' ? 'control' : m === 'option' ? 'alt' : m)
  const key = step.key === 'return' ? 'enter' : step.key === 'forwarddelete' ? 'delete' : step.key
  if (new Set(mods).size !== mods.length || mods.includes('fn') || mods.includes('win') ||
      (mods.includes('alt') && key === 'tab') ||
      (mods.some(m => m === 'control' || m === 'alt') && ['escape', 'esc'].includes(key)) ||
      (mods.includes('control') && mods.includes('alt') && key === 'delete')) {
    throw new Error('Unsupported Windows shortcut for a single application window')
  }
  return { ...step, key, mods }
}

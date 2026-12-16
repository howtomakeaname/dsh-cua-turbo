// AX can expose a list of paragraphs or one focused multiline editor.
// Only rewrite fully selected paragraphs whose visible values can be verified.
const area = /^\s*-?\s*\[[\w.:-]+\] AXTextArea\s+/
const paragraph = /^((?:[\w.:-]+(?:=[\w.:-]+)?\s+)*)= ("(?:[^"\\]|\\.)*") (.*)$/u

function lines(view, selected) {
  if (view.incomplete || view.secureFocus) return
  const result = []
  const areas = view.tree.split('\n').filter(row => area.test(row))
  for (const row of areas) {
    const content = row.replace(area, '')
    const m = paragraph.exec(content)
    if (!m) {
      // Labeled style controls are not document paragraphs.
      if (/^[^"]+"[^"]+" = /.test(content) && !/\bselected\b/.test(content)) continue
      return
    }
    if (!/\bvalueWritable=true\b/.test(m[1])) return
    let text
    try { text = JSON.parse(m[2]) } catch { return }
    if (!text || /[\x00-\x09\x0b-\x1f\x7f]/u.test(text)) return
    if (selected && !m[3].startsWith('selection=[0,' + text.length + '] selectedText=' + m[2])) return
    if (text.includes('\n')) {
      // One editor, no sibling document areas. The exact UTF-16 selection
      // above is required even on platforms without an AXSelected flag.
      if (areas.length !== 1 || text.length > 4096 || !/\bfocused\b/.test(m[1]) ||
          /\bdisabled\b/.test(m[1])) return
      return text.split('\n')
    }
    if (selected && !/\bselected\b/.test(m[1])) return
    result.push(text)
  }
  if (!result.length || result.join('\n').length > 4096) return
  return result
}

export function replaceLines(view, changes, wholeDocument = false) {
  const before = lines(view, true)
  if (!before) throw new Error('Select all plain-text paragraphs and check the selection before replacing lines')
  let text
  if (wholeDocument) {
    if (before.length !== changes.length || before.some((line, i) => line !== changes[i][0])) {
      throw new Error('Whole document must match the exact selected paragraphs in order')
    }
    text = changes.map(([, line]) => line).join('\n')
  } else {
    const replacements = new Map(changes)
    for (const old of replacements.keys()) {
      if (before.filter(line => line === old).length !== 1) throw new Error('Each source line must occur exactly once')
    }
    text = before.map(line => replacements.get(line) ?? line).join('\n')
  }
  if (text.length > 4096) throw new Error('Replacement exceeds the selection limit')
  return { text, verify: next => lines(next, false)?.join('\n') === text }
}

// Keep paragraph boundaries explicit in the model's observation. Never expose
// content from outside a filtered, redacted or truncated public tree.
export function visibleParagraphs(frame) {
  if (!frame.tree || frame.incomplete || !frame.tree.includes('AXTextArea')) return
  const values = lines(frame, false)
  if (values?.length >= 2 && values.length <= 64) return values
}

// A low-level multi-line paste may also be a complete plain-text edit.
// Never infer a whole document from an insertion point or a partial selection.
export function selectedDocument(view, text) {
  if (!text?.includes('\n') || text.length > 4096 || /[\x00-\x09\x0b-\x1f\x7f]/u.test(text)) return
  const before = lines(view, true)
  if (!before || before.length > 64 || before.join('\n') === text || before.length !== text.split('\n').length) return
  return { text, verify: next => lines(next, false)?.join('\n') === text }
}

// Selecting a document can enable toolbar controls and renumber unrelated
// elements. Only a verified full-text replacement can use this comparison.
// Keep exact editor rows, their container paths and all keyboard targets.
export function sameSelection(before, after, windowId) {
  function signature(view) {
    if (!windowId || view.focused !== windowId || view.image || !lines(view, true)) return
    const path = [], editors = []
    let window
    for (const row of view.tree.split('\n')) {
      const entry = /^(\s*)- (?:\[[\w.:-]+\] )?(AX\w+)\b/.exec(row)
      if (!entry) continue
      const [, indent, role] = entry
      if (role === 'AXWindow') {
        if (window || !row.includes('"')) return
        window = row
      }
      if (/^AX(?:Dialog|Sheet|Alert|Popover|Menu)$/.test(role) ||
          (role !== 'AXTextArea' && /\bfocused\b/.test(row.split('"')[0]))) return
      while (path.at(-1)?.indent >= indent.length) path.pop()
      if (role === 'AXTextArea' && area.test(row) && paragraph.test(row.replace(area, ''))) {
        editors.push([...path.map(item => item.row), row])
      }
      path.push({indent:indent.length,row})
    }
    if (window && editors.length) return JSON.stringify([view.bounds, window, editors])
  }
  const expected = signature(before)
  return !!expected && expected === signature(after)
}

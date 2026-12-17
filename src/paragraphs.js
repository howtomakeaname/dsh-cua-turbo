// The provider reports one anonymous AX text area per plain-text paragraph.
// Only rewrite fully selected paragraphs whose visible values can be verified.
const area = /^\s*-?\s*\[[\w.:-]+\] AXTextArea\s+/
const paragraph = /^((?:[\w.:-]+(?:=[\w.:-]+)?\s+)*)= ("(?:[^"\\]|\\.)*") (.*)$/u

function lines(view, selected) {
  if (view.incomplete || view.secureFocus) return
  const result = []
  for (const row of view.tree.split('\n')) {
    if (!area.test(row)) continue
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
    if (!text || /[\r\n\x00-\x1f]/u.test(text)) return
    if (selected && (!/\bselected\b/.test(m[1]) ||
        !m[3].startsWith('selection=[0,' + text.length + '] selectedText=' + m[2]))) return
    result.push(text)
  }
  if (!result.length || result.join('\n').length > 4096) return
  return result
}

// Some hosts expose an entire plain-text document as one multi-line AXTextArea
// instead of one element per paragraph. Treat that as a single text block only
// when it is the focused writable value, the window exposes no formatting
// controls, and (when selected) the selection covers the whole value exactly.
// Rich or ambiguous surfaces fall through.
export function textBlock(view, selected = false) {
  if (view.incomplete || view.secureFocus) return
  if (/\bAX(?:Toolbar|ColorWell)\b/.test(view.tree)) return
  const rows = view.tree.split('\n').filter(row => area.test(row))
  if (rows.length !== 1) return
  const content = rows[0].replace(area, '')
  const m = paragraph.exec(content)
  if (!m || !/\bvalueWritable=true\b/.test(m[1]) || !/\bfocused\b/.test(m[1])) return
  let text
  try { text = JSON.parse(m[2]) } catch { return }
  if (typeof text !== 'string' || !text || text.length > 4096 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) return
  if (selected && (!/\bselected\b/.test(m[1]) ||
      !m[3].startsWith('selection=[0,' + text.length + '] selectedText=' + m[2]))) return
  const eol = text.includes('\r\n') ? '\r\n' : text.includes('\r') ? '\r' : '\n'
  return { text, eol }
}

function rewriteText(before, changes, wholeDocument) {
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
  return text
}

export function replaceLines(view, changes, wholeDocument = false) {
  const before = lines(view, true)
  if (before) {
    const text = rewriteText(before, changes, wholeDocument)
    return { text, verify: next => lines(next, false)?.join('\n') === text }
  }
  const block = textBlock(view, true)
  if (!block) throw new Error('Select all plain-text paragraphs and check the selection before replacing lines')
  const originalLines = block.text.split(block.eol)
  let text
  if (wholeDocument) {
    if (originalLines.length !== changes.length || originalLines.some((line, i) => line !== changes[i][0])) {
      throw new Error('Whole document must match the exact selected paragraphs in order')
    }
    text = changes.map(([, line]) => line).join(block.eol)
  } else {
    const replacements = new Map(changes)
    for (const old of replacements.keys()) {
      if (originalLines.filter(line => line === old).length !== 1) throw new Error('Each source line must occur exactly once')
    }
    text = originalLines.map(line => replacements.get(line) ?? line).join(block.eol)
  }
  if (text.length > 4096) throw new Error('Replacement exceeds the selection limit')
  return { text, verify: next => textBlock(next, false)?.text === text ||
    normalize(lines(next, false)?.join('\n')) === normalize(text) }
}

const normalize = text => text?.replace(/\r\n?/g, '\n')

// Pure preflight for a fixed plan containing cmd+a + replace-lines. It runs
// before the first key is dispatched, so an unsupported multi-line/rich layout
// cannot leave the document selected after a late failure.
export function preflightReplace(view, changes, wholeDocument = false) {
  const before = lines(view, false)
  if (before) return rewriteText(before, changes, wholeDocument)
  const block = textBlock(view, false)
  if (!block) throw new Error('Need one verifiable plain-text surface before selecting all')
  const originalLines = block.text.split(block.eol)
  if (wholeDocument) {
    if (originalLines.length !== changes.length || originalLines.some((line, i) => line !== changes[i][0])) {
      throw new Error('Whole document must match the exact selected paragraphs in order')
    }
    const text = changes.map(([, line]) => line).join(block.eol)
    if (text.length > 4096) throw new Error('Replacement exceeds the selection limit')
    return text
  }
  const replacements = new Map(changes)
  for (const old of replacements.keys()) {
    if (originalLines.filter(line => line === old).length !== 1) throw new Error('Each source line must occur exactly once')
  }
  const text = originalLines.map(line => replacements.get(line) ?? line).join(block.eol)
  if (text.length > 4096) throw new Error('Replacement exceeds the selection limit')
  return text
}

// Keep paragraph boundaries explicit in the model's observation. Never expose
// content from outside a filtered, redacted or truncated public tree.
export function visibleParagraphs(frame) {
  if (!frame.tree || frame.incomplete || !frame.tree.includes('AXTextArea')) return
  const values = lines(frame, false) ?? textBlock(frame, false)?.text.split(/\r\n|\n|\r/)
  if (values?.length >= 2 && values.length <= 64) return values
}

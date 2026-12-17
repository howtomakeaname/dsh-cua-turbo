import { checkboxMatches, describe } from './controls.js'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const treeLimits = Object.freeze({ maxElements: 1200, maxDepth: 32 })
export const expandedLimits = Object.freeze({ maxElements: 4000, maxDepth: 48 })
const secure = /AXSecureTextField|AXSecureInput|password(?:field| edit)|密码框/i
const actionable = /^\s*-?\s*\[([\w.:-]+)\]\s+/
const costly = /\b(send|submit|purchase|pay|buy|checkout|delete|remove|trash|erase|confirm|post|publish|transfer|allow|grant|install|subscribe|share|discard|sign in|password|token|secret)\b|发送|提交|支付|购买|删除|移除|确认|转账|授权|发布|分享|密码|密钥|安装|允许/iu
const transientRead = /NATIVE_ERROR|AXError|Accessibility read .*failed|AXFocusedWindow|error -2520\d/i

// Reads are idempotent, so a transient accessibility failure can be retried.
// Never apply this to input calls: a timed-out input may already have landed.
export async function retryRead(read, signal, attempts = 3) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read()
    } catch (error) {
      if (attempt >= attempts - 1 || !transientRead.test(error?.message ?? '')) throw error
      await delay(80 * (attempt + 1), undefined, { signal })
    }
  }
}

export function indexRows(visible) {
  const elements = new Map()
  for (const row of visible) {
    const id = actionable.exec(row)?.[1]
    if (id) elements.set(id, elements.has(id) ? null : row)
  }
  return elements
}

export function summarize(state, image) {
  const rows = state.tree.split('\n')
  const visible = rows.filter(row => !secure.test(row))
  const tree = visible.join('\n')
  const elements = indexRows(visible)
  const bounds = state.windows?.find(w => w.windowId === state.windowId)?.bounds
  const material = [state.appHandle, state.windowId, state.focusedWindowId, bounds, state.truncated,
    state.hasUnreadableElements, tree, image?.attachment?.attachmentId ?? image?.attachmentId]
  const frame = createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 24)
  return { frame, tree, elements, image, bounds, at: performance.now(), time: Date.now(),
    snapshotId: state.snapshotId, focused: state.focusedWindowId,
    secureFocus: rows.some(row => secure.test(row) && /\bfocused\b/.test(row)),
    incomplete: Boolean(state.truncated || state.hasUnreadableElements) }
}

// Calc's name box is often well past the compact tree limit. A visible cell
// with the same title does not mean the keyboard will edit that cell.
const nameBox = /^[ \t]*- (?:\[[\w.:-]+\] )?AXGroup\b[^"\n]*"(?:Name Box|名称框|名称方框)"[^\n]*$/gm
const address = /^[ \t]*- \[[\w.:-]+\] AXComboBox\b[^"\n]*"([A-Z]{1,3}[1-9]\d{0,6})" = "\1"(?=\s|$)/

export function grid(view) {
  if (view.secureFocus || !view.tree.includes('AXTable') ||
      !/^[ \t]*- (?:\[[\w.:-]+\] )?AXTable\b/m.test(view.tree)) return
  const boxes = [...view.tree.matchAll(nameBox)]
  if (!boxes.length) return
  if (boxes.length !== 1 || view.incomplete) return {}
  const next = view.tree.slice(boxes[0].index + boxes[0][0].length + 1)
  const activeCell = address.exec(next)?.[1]
  if (!activeCell) return {}
  // The name box can keep displaying a stale address when the window is
  // inactive. Confirm the grid and its actual keyboard target independently.
  const focused = [...view.tree.matchAll(/^[ \t]*- \[[\w.:-]+\] AXTextField focused\b[^"\n]*"([A-Z]{1,3}[1-9]\d{0,6})"/gm)]
  const gridFocused = /^[ \t]*- (?:\[[\w.:-]+\] )?AXTable focused\b/m.test(view.tree) &&
    focused.length === 1 && focused[0][1] === activeCell
  return { activeCell, gridFocused }
}

export function publicFrame(view, query, prior) {
  const result = { frame: view.frame, capturedAt: view.time, incomplete: view.incomplete }
  if (prior === view.frame) return { ...result, changed: false }
  if (prior) result.changed = true
  if (!query) Object.assign(result, grid(view))
  const terms = query?.split('|').map(s => s.trim()).filter(Boolean)
  if (terms && !terms.length) terms.push(query)
  let text = terms?.length ? view.tree.split('\n').filter(row => terms.some(t => contains(row, t))).join('\n') : view.tree
  if (text.length > 12000) {
    // Drop generic containers and provider metadata before truncating a large window.
    // Preserve quoted text verbatim. Execution always resolves against the full tree.
    text = text.split('\n').map(line => line.trim())
      .filter(line => !/^- (?:\[[^\]]+\] )?AXGroup(?: expanded=false)?$/.test(line))
      .map(line => line.replace(/"(?:[^"\\]|\\.)*"| (?:expanded=false|selection=(?:unavailable|\[[\d,]+\])|selectionWritable=\w+|valueWritable=false)(?= |$)/g,
        token => token.startsWith('"') ? token : '')).join('\n')
    result.compact = true
  }
  if (text.length > 12000) result.incomplete = true
  result.tree = text.slice(0, 12000)
  if (view.image) result.image = view.image
  return result
}

export function satisfies(view, assertion) {
  if (/^activeCell\s*=/i.test(assertion)) {
    const cell = /^activeCell\s*=\s*([A-Z]{1,3}[1-9]\d{0,6})$/i.exec(assertion)?.[1]
    const selection = grid(view)
    return !!(cell && selection?.gridFocused && selection.activeCell === cell.toUpperCase())
  }
  return checkboxMatches(view, assertion) ?? contains(view.tree, assertion)
}

export function contains(text, query) {
  return text.toLowerCase().includes(query.toLowerCase())
}

// Editable values prove what was entered, not that a later action completed.
// Window titles are often stale during transitions, so prefer live rows
// (static text, headings, buttons, toast groups) and use a title only when the
// tree exposes no other non-editable carrier at all.
export function containsVisible(view, query) {
  const rows = view.tree.split('\n').filter(row => !/\bAX(?:Secure)?(?:TextField|TextArea|ComboBox)\b/.test(row))
  const live = rows.filter(row => !/\bAXWindow\b/.test(row))
  return (live.length ? live : rows).some(row => contains(row, query))
}

// Parse the provider's AX row into role/title without letting ids, values,
// flags or geometry leak into label matching. The title is the first quoted
// string after the role that is not the value of a key=value attribute.
// description is a semantic fallback when no visible title exists.
function semanticText(text) {
  let depth = 0, fallback
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"' && depth === 0) {
      let end = i + 1
      while (end < text.length) {
        if (text[end] === '\\') { end += 2; continue }
        if (text[end] === '"') break
        end++
      }
      const raw = text.slice(i, end + 1)
      let value
      try { value = JSON.parse(raw) } catch { return fallback }
      const prefix = text.slice(0, i).trimEnd()
      if (prefix.endsWith('=')) {
        const key = /([\w-]+)\s*=$/.exec(prefix)?.[1]?.toLowerCase()
        if (typeof value === 'string' && ['description', 'title', 'aria-label'].includes(key)) fallback ??= value
      } else if (value) return value
      i = end
      continue
    }
    if (char === '[') depth++
    else if (char === ']') depth = Math.max(0, depth - 1)
  }
  return fallback ?? null
}

function rowTitle(row) {
  const m = /^\s*-?\s*\[([\w.:-]+)\]\s+(AX\w+)\b(.*)$/u.exec(row)
  if (!m) return
  return { id: m[1], role: m[2], title: semanticText(m[3]), disabled: /\bdisabled\b/.test(m[3]) }
}

const nonFindRole = /^AX(?:StaticText|Heading|Group|Window|WebArea|ScrollArea|Image|MenuBar)$/u

function findRows(view) {
  if (view.incomplete || [...view.elements.values()].includes(null)) return
  const rows = []
  for (const row of view.elements.values()) {
    const item = rowTitle(row)
    if (item?.title && !nonFindRole.test(item.role)) rows.push(item)
  }
  return rows
}

export function hasFindable(view, query) {
  const rows = findRows(view)
  return !!rows?.some(item => contains(item.title, query))
}

function findOne(view, query) {
  const rows = findRows(view)
  if (!rows) throw new Error('Incomplete or ambiguous control tree')
  // Exact title wins even when other controls contain the text as a substring.
  // Values, ids and flags no longer participate in a label lookup.
  const exact = rows.filter(item => item.title.toLowerCase() === query.toLowerCase())
  if (exact.length === 1) return exact[0].id
  if (exact.length > 1) throw new Error('Need one unambiguous match in a complete window tree')
  const hits = rows.filter(item => contains(item.title, query))
  if (hits.length === 1) return hits[0].id
  throw new Error('Need one unambiguous match in a complete window tree')
}

// AX bounds are global display points. Guide markers use the same window ratios as input.
function marker(step, row, bounds) {
  if (step.from) return { from: step.from, to: step.to }
  if (step.x !== undefined) return { x: step.x, y: step.y }
  const rect = /\bbounds=\[([^\]]+)\]$/.exec(row ?? '')?.[1].split(',').map(Number)
  if (!bounds?.width || !bounds.height || rect?.length !== 4 || !rect.every(Number.isFinite)) return null
  const [x, y, w, h] = rect
  const px = Math.floor((x + w / 2 - bounds.x) / bounds.width * 1000)
  const py = Math.floor((y + h / 2 - bounds.y) / bounds.height * 1000)
  if (px < 0 || py < 0 || px > 999 || py > 999) return null
  return { x: px, y: py }
}

export function resolve(step, view, target, mode) {
  const { appHandle, windowId, caps } = target
  const scope = { appHandle, windowId }
  const drive = mode === 'drive'
  let row, id = step.id
  if (step.op === 'menu') {
    const hits = [...view.elements].filter(([, label]) => label && /\] AX(?:PopUp|Menu)Button\b/.test(label) && contains(label, step.text))
    if (view.incomplete || hits.length !== 1) throw new Error('Expected a single matching popup button')
    id = hits[0][0]
  }
  if (step.op === 'find') {
    id = findOne(view, step.text)
  }
  if (id !== undefined) {
    row = view.elements.get(id)
    if (!row || /\bdisabled\b/.test(row)) throw new Error('Missing, ambiguous or disabled element. Observe again.')
  }
  const element = { snapshotId: view.snapshotId, elementId: id }
  const point = { x: step.x, y: step.y, relative: true }
  let method, params
  switch (step.op) {
    case 'invoke': case 'menu': case 'find':
      method = 'invoke'
      params = element
      break
    case 'show':
      method = 'show'
      params = {}
      break
    case 'activate':
      if (mode === 'background') throw new Error('Activation requires explicit drive mode')
      method = 'activate'
      delete scope.windowId
      params = {}
      break
    case 'hold':
      method = 'click'
      params = { ...point, holdMs: step.ms }
      break
    case 'click':
      method = 'click'
      params = { ...(row ? element : point), ...(step.kind === 'double' && { clickCount: 2 }),
        ...(step.kind === 'right' && { mouseButton: 'right' }) }
      break
    case 'move':
      method = 'mouseMove'
      params = point
      break
    case 'drag':
      method = 'drag'
      params = { fromX: step.from.x, fromY: step.from.y, toX: step.to.x, toY: step.to.y, relative: true }
      break
    case 'scroll':
      method = 'scroll'
      params = { ...point, deltaLinesX: step.dx, deltaLinesY: step.dy }
      break
    case 'set': case 'select':
      method = step.op === 'set' ? 'setValue' : 'selectText'
      params = { ...element, [step.op === 'set' ? 'value' : 'text']: step.text }
      break
    case 'type': case 'key': case 'paste': {
      if (!view.snapshotId) throw new Error('Keyboard input needs accessibility focus')
      if (view.secureFocus) throw new Error('Secure input requires manual takeover')
      if (!caps.keyboard.includes('window')) {
        if (!caps.keyboard.includes('app') || view.focused !== windowId) {
          throw new Error('Target is not the focused window of the application')
        }
        delete scope.windowId
      }
      method = { type: 'typeText', key: 'pressKey', paste: 'paste' }[step.op]
      params = step.op === 'key' ? { key: step.key, modifiers: step.mods } : { text: step.text }
      break
    }
    default: throw new Error('Unsupported action')
  }
  if (!caps.methods.includes(method)) throw new Error('Unavailable operation: ' + method)
  const system = drive && ['pressKey', 'click', 'mouseMove', 'drag'].includes(method)
  if (system && !caps.systemInput) throw new Error('System input is disabled in DSH')
  // On macOS the native provider only emits pointer prepare work for requests
  // that carry a windowId; invoke/setValue are bound by snapshotId instead.
  // Other providers keep explicit window scope until their contract is known.
  const targetScope = (method === 'invoke' || method === 'setValue') && caps.platform === 'macos' ? { appHandle } : scope
  const op = { method, params: { ...targetScope, ...params, ...(system && { useSystemInput: true }) } }
  const keyRisk = step.op === 'key' && (['return', 'enter', 'delete', 'forwarddelete', 'backspace', 'space'].includes(step.key) ||
    step.mods.some(m => ['control', 'command', 'win'].includes(m)) && !['a', 'c', 'f', 'l', 't', 'tab'].includes(step.key))
  const approval = system || (step.op === 'paste' && /[\n\t]/.test(step.text)) || step.op === 'activate' || keyRisk || costly.test(row?.split(' actions=')[0] ?? '') || costly.test(step.text ?? '') ||
    (!row && ['click', 'hold', 'drag'].includes(step.op))
  return { op, approval, label: row?.slice(0, 240) ?? '', marker: mode === 'guide' ? marker(step, row, view.bounds) : null }
}

// A surface never outlives a single bounded execution.
export class Surface {
  constructor(call, target, signal, metrics, args) {
    Object.assign(this, { call, target, signal, metrics, args })
  }

  async read() {
    const { appHandle, windowId } = this.target
    const start = performance.now()
    const { mode, screenOnly, vision } = this.args
    let state = { appHandle, windowId, tree: '' }
    if (!screenOnly) {
      const details = { ...(mode === 'guide' && { details: true }), ...(this.args.includeMenus && { includeMenus: true }) }
      if (this.target.first) {
        state = this.target.first
        delete this.target.first
        if (state.truncated) {
          this.expanded = true
          state = await retryRead(() => this.call('getState', { appHandle, windowId, ...expandedLimits, ...details }), this.signal)
        }
      } else {
        state = await retryRead(() => this.call('getState', { appHandle, windowId,
          ...(this.expanded ? expandedLimits : treeLimits), ...details }), this.signal)
        if (state.truncated && !this.expanded) {
          // Large web pages often exceed the small default tree. Retry once with
          // a larger bound so exact-title operations can still be proven unique.
          this.expanded = true
          state = await retryRead(() => this.call('getState', { appHandle, windowId, ...expandedLimits, ...details }), this.signal)
        }
      }
      if (state.appHandle !== appHandle || state.windowId !== windowId || !state.snapshotId) {
        throw new Error('Unexpected observation target')
      }
    }
    const image = vision || screenOnly ? await retryRead(() => this.call('screenshot', { appHandle, windowId }), this.signal) : undefined
    const next = summarize(state, image)
    this.metrics.reads++
    this.metrics.observeMs += performance.now() - start
    if (this.view?.frame === next.frame) this.metrics.unchanged++
    this.view = next
    this.dirty = false
    return next
  }

  async poll({ until, frame, timeout, assertion, matches }) {
    const deadline = performance.now() + timeout
    let pause = 35
    for (;;) {
      const view = await this.read()
      if (matches ? matches(view) : assertion ? satisfies(view, assertion) : until ? containsVisible(view, until) : view.frame !== frame) return true
      const left = deadline - performance.now()
      if (left <= 0) return false
      await delay(Math.min(left, pause), undefined, { signal: this.signal })
      pause = Math.min(pause * 1.6, 300)
    }
  }

  async verifyUnchanged() {
    const previous = this.view.frame
    if ((await this.read()).frame !== previous) throw new Error('Window changed. Observe before resuming.')
  }
}

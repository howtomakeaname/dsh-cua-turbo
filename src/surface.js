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
  const selection = grid(view)
  if (!query) Object.assign(result, selection)
  // Filtering may hide the selected address, never a known loss of focus.
  else if (selection?.gridFocused === false) result.gridFocused = false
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

function focusedEditor(tree) {
  const candidates = tree.split('\n').filter(line =>
    /^[ \t]*- \[[\w.:-]+\] AX(?:TextField|TextArea|ComboBox) focused\b[^"\n]*\bvalueWritable=true\b/.test(line))
  // A stale cell can retain AXFocused after its grid lost keyboard focus.
  return candidates.length === 1 &&
    !/AXTextField\b[^"]*"[A-Z]{1,3}[1-9]\d{0,6}"/.test(candidates[0])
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
    const hits = [...view.elements].filter(([, label]) => label &&
      !/^\s*-?\s*\[[^\]]+\] AX(?:StaticText|Heading|Group|Window|WebArea)\b/.test(label) && contains(label, step.text))
    // Prefer a unique full title over longer alternatives. Only disambiguate when
    // every candidate has a recognized title. Never use selection order as a tie-break.
    const controls = hits.map(([, label]) => describe(label))
    const exact = controls.filter(item => item?.name.toLowerCase() === step.text.toLowerCase())
    if (view.incomplete || [...view.elements.values()].includes(null)) throw new Error('Incomplete or ambiguous control tree')
    if (exact.length === 1 && controls.every(Boolean)) id = exact[0].id
    else if (hits.length === 1) id = hits[0][0]
    else throw new Error('Need one unambiguous match in a complete window tree')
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
      if (step.op !== 'key' && grid(view)?.gridFocused === false &&
          !focusedEditor(view.tree)) {
        throw new Error('No focused grid or writable editor. Stop typing and confirm focus.')
      }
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
  const op = { method, params: { ...scope, ...params, ...(system && { useSystemInput: true }) } }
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
        if (state.truncated && !this.expanded) {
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
      if (matches ? matches(view) : assertion ? satisfies(view, assertion) : until ? contains(view.tree, until) : view.frame !== frame) return true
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

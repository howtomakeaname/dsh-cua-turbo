import { actionRisk } from './review.js'
import { checkboxMatches, describe } from './controls.js'
import { windowsContains, windowsMatch, windowsSelectionCheck, windowsTree } from './windows.js'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const treeLimits = Object.freeze({ maxElements: 1200, maxDepth: 32 })
export const expandedLimits = Object.freeze({ maxElements: 4000, maxDepth: 48 })
const secure = /AXSecureTextField|AXSecureInput|password(?:field| edit)|密码框/i
// windowsTree marks protected controls before this pass. Never interpret
// arbitrary words inside a Notepad document as roles or accessibility flags.
const windowsSecure = /^(?:[ \t]*- \[[\d/-]+\] )?AXSecure(?:TextField|Input)\b/
const actionable = /^\s*-?\s*\[([\w.:/-]+)\]\s+/
const transientRead = /NATIVE_ERROR|AXError|Accessibility read .*failed|AXFocusedWindow|error -2520\d|WINDOW_CHANGED: The window changed during AX observation\b/i

// Reads are idempotent, so a transient accessibility failure can be retried.
// Never apply this to input calls: a timed-out input may already have landed.
export async function retryRead(read, signal, attempts = 3, metrics) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read()
    } catch (error) {
      if (attempt >= attempts - 1 || !transientRead.test(error?.message ?? '')) throw error
      const waiting = performance.now()
      await delay(80 * (attempt + 1), undefined, { signal })
      if (metrics) {
        metrics.retries++
        metrics.retryMs += performance.now() - waiting
      }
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

export function summarize(state, image, platform, normalizedTree) {
  const windows = platform === 'windows'
  const rows = (normalizedTree ?? (windows ? windowsTree(state.tree) : state.tree)).split('\n')
  const protectedRow = windows ? windowsSecure : secure
  const visible = rows.filter(row => !protectedRow.test(row))
  const tree = visible.join('\n')
  const elements = indexRows(visible)
  const bounds = state.windows?.find(w => w.windowId === state.windowId)?.bounds
  const secureFocus = rows.some(row => protectedRow.test(row) && /\bfocused\b/.test(windows ? row.split('"', 1)[0] : row))
  const material = [state.appHandle, state.windowId, state.focusedWindowId, bounds, state.truncated, ...(windows ? [secureFocus] : []),
    state.hasUnreadableElements, tree, image?.attachment?.attachmentId ?? image?.attachmentId]
  const frame = createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 24)
  return { frame, tree, elements, image, bounds, at: performance.now(), time: Date.now(),
    snapshotId: state.snapshotId, focused: state.focusedWindowId,
    secureFocus, ...(windows && { windows: true }),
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
  return checkboxMatches(view, assertion) ??
    (view.windows ? windowsContains(view.tree, assertion) : contains(view.tree, assertion))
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

export function resolve(step, view, target, mode) {
  const { appHandle, windowId, caps } = target
  const scope = { appHandle, windowId }
  const drive = mode === 'drive'
  const windows = caps.platform === 'windows'
  let row, id = step.id
  if (windows && ['find', 'menu'].includes(step.op)) {
    const hits = [...view.elements].filter(([, label]) => label && windowsMatch(label, step))
    if (view.incomplete || [...view.elements.values()].includes(null) || hits.length !== 1) {
      throw new Error('Need one unambiguous Windows control title in a complete window tree')
    }
    id = hits[0][0]
  } else if (step.op === 'menu') {
    const hits = [...view.elements].filter(([, label]) => label && /\] AX(?:PopUp|Menu)Button\b/.test(label) && contains(label, step.text))
    if (view.incomplete || hits.length !== 1) throw new Error('Expected a single matching popup button')
    id = hits[0][0]
  }
  if (!windows && step.op === 'find') {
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
    if (!row || /\bdisabled\b/.test(windows ? row.split('"', 1)[0] : row)) throw new Error('Missing, ambiguous or disabled element. Observe again.')
    if (windows && step.op === 'set' && !/\bvalueWritable=true\b/.test(row.split('"', 1)[0])) {
      throw new Error('Windows control does not expose a writable value')
    }
  }
  const element = { snapshotId: view.snapshotId, elementId: id }
  const point = { x: step.x, y: step.y, relative: true }
  let method, params
  switch (step.op) {
    case 'invoke': case 'menu': case 'find':
      if (windows && /\] AXMenuButton\b/.test(row.split('"', 1)[0])) {
        if (!row.split('"', 1)[0].includes(' expanded=false')) throw new Error('Menu already open. Observe again.')
        method = 'performAction'
        params = { ...element, action: 'ExpandCollapse.Expand' }
      } else {
        method = 'invoke'
        params = element
      }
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
  const op = { method, params: { ...scope, ...params, ...(system && { useSystemInput: true }) } }
  const risk = actionRisk(step, row, system, view.tree) ?? (windows && step.op === 'paste' ? 'clipboard' : undefined)
  const verifySelection = windows && windowsSelectionCheck(view, step)
  return { op, approval: !!risk, risk, label: row?.slice(0, 240) ?? '', marker: mode === 'guide' ? marker(step, row, view.bounds) : null,
    ...(verifySelection && { verifySelection }) }
}

// Window chrome alone is not evidence that an app exposes its content.
// Reevaluate after every read so a canvas can turn back into a normal form.
function needsPixels(state) {
  if (secure.test(state.tree)) return false
  if (state.truncated || state.hasUnreadableElements) return true
  // AppKit often repeats the window title as an AXStaticText child.
  const title = /\bAXWindow\b[^"\n]*("(?:[^"\\]|\\.)*")/.exec(state.tree)?.[1]
  let hasContent = false
  for (const row of state.tree.split('\n')) {
    if (/\bAXCanvas\b/.test(row)) return true
    if (/\bsubrole=AX(?:Close|FullScreen|Zoom|Minimize)Button\b/.test(row)) continue
    if (title && /\bAXStaticText\b/.test(row) && row.includes(title)) continue
    if (/\bAX(?:Button|TextField|TextArea|ComboBox|CheckBox|RadioButton|Slider|Cell|Link|PopUpButton|MenuButton|Row|List|TabGroup|Switch|Stepper|SearchField)\b/.test(row) ||
        /\bAX(?:Heading|StaticText)\b.*"[^"]+"/.test(row)) hasContent = true
  }
  return !hasContent
}

// A surface never outlives a single bounded execution.
export class Surface {
  constructor(call, target, signal, metrics, args) {
    Object.assign(this, { call, target, signal, metrics, args })
  }

  get readParams() {
    const { appHandle, windowId } = this.target
    return { appHandle, windowId, ...(this.expanded ? expandedLimits : treeLimits),
      ...(this.args.mode === 'guide' && { details: true }), ...(this.args.includeMenus && { includeMenus: true }) }
  }

  async read(requestImage = false, prefetched) {
    const { appHandle, windowId } = this.target
    const start = performance.now()
    const { screenOnly, vision } = this.args
    let state = { appHandle, windowId, tree: '' }
    if (!screenOnly) {
      const readTree = () => retryRead(async () => {
        // A combined write already attempted the first read. Retry only getState.
        const first = prefetched
        prefetched = undefined
        const started = performance.now()
        try {
          if (!first) return await this.call('getState', this.readParams)
          if (first.error) throw new Error(first.error)
          return first.state
        } finally {
          const elapsed = first?.ms ?? (performance.now() - started)
          this.metrics.axCalls++
          this.metrics.axMs += elapsed
          if (this.expanded) {
            this.metrics.expandedCalls++
            this.metrics.expandedMs += elapsed
          }
        }
      }, this.signal, 3, this.metrics)
      state = this.target.first ?? await readTree()
      delete this.target.first
      for (;;) {
        if (state?.appHandle !== appHandle || state.windowId !== windowId || !state.snapshotId) {
          throw new Error('Unexpected observation target')
        }
        if (!state.truncated || this.expanded) break
        this.expanded = true
        state = await readTree()
      }
    }
    // Use the same normalized roles for automatic screenshots and redaction.
    const platform = this.target.caps.platform
    const tree = platform === 'windows' ? windowsTree(state.tree) : state.tree
    let image
    this.hasSecureField = secure.test(tree)
    if (requestImage && this.hasSecureField && !vision) throw Error('Automatic screenshot blocked on a protected window')
    const automatic = this.autoVision && (requestImage || needsPixels({ ...state, tree }))
    if (vision || screenOnly || automatic) {
      if (automatic) this.metrics.autoScreenshots++
      image = await retryRead(async () => {
        const started = performance.now()
        this.metrics.screenshotCalls++
        try { return await this.call('screenshot', { appHandle, windowId }) }
        finally { this.metrics.screenshotMs += performance.now() - started }
      }, this.signal, 3, this.metrics)
    }
    const processing = performance.now()
    const next = summarize(state, image, platform, tree)
    this.metrics.summarizeMs += performance.now() - processing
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
      if (matches ? matches(view) : assertion ? satisfies(view, assertion) :
        until ? (view.windows ? windowsContains(view.tree, until) : contains(view.tree, until)) : view.frame !== frame) return true
      const left = deadline - performance.now()
      if (left <= 0) return false
      await delay(Math.min(left, pause), undefined, { signal: this.signal })
      pause = Math.min(pause * 1.6, 300)
    }
  }

  async verifyUnchanged() {
    const previous = this.view.frame
    if ((await this.read(this.autoVision && !!this.view.image)).frame !== previous) throw new Error('Window changed. Observe before resuming.')
  }
}

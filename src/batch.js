import { metrics, report, validate } from './run.js'
import { compile } from './workflow.js'

const allowed = ['observe', 'watch', 'act', 'apply']
const keys = new Set(['op','app','windowId','query','plan','frame','timeoutMs','until',
  'replacements','fields','path','enable','disable','submit','menu','includeMenus','table'])

// Validate the whole envelope before touching any window. Children cannot
// widen a preview, ask a second planner, execute code, or change transport.
export function prepareBatch(args) {
  if (!args || args.op !== 'batch' || Object.keys(args).some(k => !['op','steps','mode'].includes(k)) ||
      ![undefined,'preview','background'].includes(args.mode) || !Array.isArray(args.steps) ||
      args.steps.length < 1 || args.steps.length > 6 || JSON.stringify(args.steps).length > 24576) {
    throw new Error('Use batch with 1..6 steps and one preview or background mode')
  }
  return args.steps.map(step => {
    if (!step || !allowed.includes(step.op) || Object.keys(step).some(k => !keys.has(k))) {
      throw new Error('Use observe, watch, act or apply inside batch. Specify mode only on batch.')
    }
    const action = step.op === 'apply' || step.op === 'act'
    const part = compile(action ? { ...step, mode: args.mode ?? 'preview' } : step)
    validate(part)
    return part
  })
}

function accumulate(total, part, offset) {
  if (part.firstInputMs != null) total.firstInputMs ??= offset + part.firstInputMs
  for (const [k, v] of Object.entries(part)) {
    if (k !== 'firstInputMs' && k !== 'totalMs' && typeof v === 'number') total[k] = (total[k] ?? 0) + v
  }
}

// Run through the normal per-window driver, including approvals, stale frame
// checks, cancellation and readback. Never queue later writes on a failed step.
export async function runBatch(steps, execute, signal, total = metrics()) {
  const start = performance.now(), results = []
  let status = 'observed'
  for (const [index, step] of steps.entries()) {
    signal.throwIfAborted()
    const part = metrics(), offset = performance.now() - start
    let result
    try {
      result = await execute(step, part)
      signal.throwIfAborted()
    } catch (error) {
      signal.throwIfAborted()
      throw new Error('Batch step ' + (index + 1) + ' stopped. Inspect earlier steps before resuming. ' + error.message)
    } finally {
      accumulate(total, part, offset)
      total.totalMs = performance.now() - start
    }
    const { trace, metrics: counts, ...view } = result
    // Avoid returning the same document twice. The full tree is still
    // available through a separate observe or a targeted query.
    if (view.paragraphs && !view.incomplete) delete view.tree
    results.push({ ...view, app: step.app, inputs: part.dispatched, ...(result.status === 'preview' && {trace}) })
    const state = result.status
    if (!['observed','matched','dispatched','preview'].includes(state) ||
        result.saveReadback === 'changed-after-shortcut' ||
        (state === 'dispatched' && index+1 < steps.length && result.saveReadback !== 'unchanged-after-shortcut')) {
      return { status: state === 'dispatched' ? 'unverified' : state, stoppedAt: index+1, results, metrics: report(total) }
    }
    if (state === 'preview' || state === 'dispatched') status = state
    else if (state === 'matched' && status === 'observed') status = 'matched'
  }
  return { status, results, metrics: report(total) }
}

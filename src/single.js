// Runs inside the DSH program environment for an already selected window.
// Fixed, statically resolvable button plans and read-only waits avoid returning
// to the host between every low-level CUA call; all approval/guard rules still
// come from the same run engine.
import { parsePlan } from './commands.js'
import { connect } from './connection.js'
import * as engine from './run.js'
import { indexRows, resolve, summarize, treeLimits } from './surface.js'

export function eligible(args, retained) {
  if (!retained || !args.windowId || args.query || args.vision || args.screenOnly || args.includeMenus) return
  if (args.op === 'watch') return true
  if (args.op !== 'act' || args.mode !== 'background') return
  const steps = parsePlan(args.plan)
  if (steps.some(step => step.receipt !== undefined || step.op === 'read-field')) return
  if (steps.length === 1 && ['find', 'invoke'].includes(steps[0].op)) return steps
  if (steps.length >= 2 && steps.length <= 8 && steps.every(step => ['find', 'invoke'].includes(step.op))) return steps
}

// performance.now() has different origins in the host and program processes.
export function compact({ tree, elements, at, ...rest }) {
  return { ...rest, captured: performance.timeOrigin + at }
}

export function restore({ captured, ...rest }, tree) {
  return { ...rest, tree, elements: indexRows(tree.split('\n')), at: captured - performance.timeOrigin }
}

export async function single({ args, retained, prior, guard }, cua) {
  if (!eligible(args, retained)) throw new Error('Invalid single action')
  // A stale dependency graph must never dispatch through an older engine.
  // Fall back to the host engine, whose modules were replaced by HMR.
  if (engine.PROGRAM_PROTOCOL !== 1) return { fallback: true, reason: 'program-protocol-mismatch', stats: {} }
  const stats = engine.metrics()
  const review = new Error('Host review required')
  let snapshot, observed, connectedTarget
  const call = (method, params) => cua({ method, params })
  let connected
  const driver = {
    guard,
    async call(method, params) {
      const value = await call(method, params)
      if (method === 'getState') observed = value
      return value
    },
    connect() {
      if (!connected) connected = connect({ ...args, retained, read: treeLimits }, (method, params) => {
        stats.calls++
        return call(method, params)
      }).then(target => {
        if (target.first) observed = target.first
        connectedTarget = target
        return target
      })
      return connected
    },
    approve() { throw review },
    snapshot: {
      take() {
        if (!prior) return
        const view = restore(prior.meta, prior.tree)
        const age = performance.now() - view.at
        if (age >= 0 && age <= args.reuseMs && view.frame === args.frame) return view
      },
      put(_, view) {
        if (!view.incomplete && !view.secureFocus && view.tree.length <= 12000) snapshot = compact(view)
      },
    },
  }
  try {
    const started = performance.timeOrigin + performance.now()
    const plan = args.op === 'act' ? parsePlan(args.plan) : []
    if (plan.length > 1) {
      // A multi-step program must prove before its first input that every
      // target already exists, is unique, and needs no approval. Otherwise
      // let the host run it with the normal per-step approval path.
      const target = await driver.connect()
      let safe = true
      try {
        const view = summarize(target.first, undefined)
        for (const step of plan) {
          if (resolve(step, view, target, 'background').approval) safe = false
        }
      } catch { safe = false }
      if (!safe) return { fallback: true, stats }
    }
    const result = await engine.run(args, driver, AbortSignal.timeout(120000), stats)
    return { result, snapshot, started, guard, appHandle: connectedTarget?.appHandle }
  } catch (error) {
    if (error === review && !stats.dispatched) {
      // Only a pre-input approval can return to the host for another observation.
      return { review: true, frame: observed ? summarize(observed).frame : prior?.meta.frame, stats }
    }
    if (error === review) {
      // Never replay a prefix that already dispatched input. Report a precise
      // count and let the caller observe afresh before deciding what follows.
      return { error: 'Approval required for a later step. Observe before resuming.', stats, guard }
    }
    return { error: error.message, stats, guard }
  }
}

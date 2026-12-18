// Runs inside the DSH program environment. Only an already selected window
// and a single AX invocation are eligible. Use the same engine as the host.
import { parsePlan } from './commands.js'
import { connect } from './connection.js'
import { metrics, run } from './run.js'
import { indexRows, summarize } from './surface.js'

export function eligible(args, retained) {
  if (!retained || args.op !== 'act' || args.mode !== 'background' || !args.windowId ||
      args.vision || args.screenOnly || args.query || args.includeMenus) return
  const steps = parsePlan(args.plan)
  if (steps.length === 1 && ['find', 'invoke'].includes(steps[0].op)) return steps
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
  const stats = metrics()
  const review = new Error('Host review required')
  let snapshot, observed, platform
  const call = (method, params) => cua({ method, params })
  const driver = {
    guard,
    async call(method, params) {
      const value = await call(method, params)
      if (method === 'getState') observed = value
      return value
    },
    async connect() {
      const target = await connect({ ...args, retained }, (method, params) => {
        stats.calls++
        return call(method, params)
      })
      platform = target.caps.platform
      return target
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
    const result = await run(args, driver, AbortSignal.timeout(120000), stats)
    return { result, snapshot, started, guard }
  } catch (error) {
    if (error === review && !stats.dispatched) {
      // Only a pre-input approval can return to the host for another observation.
      return { review: true, frame: observed ? summarize(observed, undefined, platform).frame : prior?.meta.frame, stats }
    }
    return { error: error.message, stats }
  }
}

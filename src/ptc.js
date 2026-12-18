// For DSH program presets. Always resolve bindings from the active run_code call.
import { askInProgram } from './approval.js'
import { connect } from './connection.js'
import { run, validate } from './run.js'
import { compile } from './workflow.js'
import { Snapshot } from './snapshot.js'

// Pull only as fast as the normal engine validates and executes each command.
// The program retains all desktop reads, approval checks and cancellation.
async function* hostStream(tools, request, signal) {
  // PTC Image objects carry a local path. Only pass the reference of the
  // current screenshot. The host resolves the finalized DSH content block.
  const { image, ...observation } = request.observation
  const screenshotId = image?.attachmentId ?? image?.attachment?.attachmentId
  if (image && !screenshotId) throw Error('Missing DSH screenshot reference')
  if (typeof tools.cua_flow !== 'function') throw Error('Enable DSH CUA Turbo in this program or supply a chunk source')
  let cursor
  try {
    do {
      signal.throwIfAborted()
      const result = await tools.cua_flow({ op: 'ptc_plan', ...(cursor
        ? { frame: cursor } : { plan: JSON.stringify({ ...request, observation, screenshotId }) }) })
      if (result?.status !== 'ptc-plan') throw Error('Update the DSH CUA Turbo host to enable program planning')
      cursor = result.cursor
      signal.throwIfAborted()
      if (result.line !== undefined) yield { type: 'text-delta', index: 0, text: result.line + '\n' }
    } while (cursor)
    yield { type: 'finish', reason: { kind: 'stop' } }
  } finally {
    if (cursor) {
      try { await tools.cua_flow({ op: 'ptc_plan', frame: cursor, plan: 'close' }) } catch { /* parent closed */ }
    }
  }
}

export function connectFlow(getTools, plan) {
  const handles = new Map()
  const snapshot = new Snapshot()
  const history = []
  let current
  const driver = {
    transport: 'ptc', snapshot,
    async call(method, params, signal) {
      signal.throwIfAborted()
      const result = await getTools().cua({ method, params })
      signal.throwIfAborted()
      return result
    },
    async connect({ op, app, windowId, query }, signal, stats) {
      const target = await connect({ op, app, windowId, query, retained: handles.get(app) }, (method, params) => {
        stats.calls++
        return driver.call(method, params, signal)
      })
      if (target.appHandle) handles.set(app, target.appHandle)
      return target
    },
    approve: (detail, signal) => askInProgram(getTools(), detail, signal),
    plan: plan ?? ((request, signal) => hostStream(getTools(), request, signal)),
  }
  async function flow(args) {
    args = compile(args, globalThis.process?.platform === 'win32' ? 'windows' : 'macos')
    validate(args)
    if (args.op === 'history') return { runs: structuredClone(history) }
    if (args.op === 'stop') {
      current?.abort()
      return { stopping: !!current }
    }
    if (current) throw new Error('Another operation is running')
    current = new AbortController()
    try {
      const signal = AbortSignal.any([current.signal, AbortSignal.timeout(120000)])
      const result = await run(args, driver, signal)
      history.push({ op: args.op, status: result.status ?? 'ok', ...result.metrics })
      if (history.length > 20) history.shift()
      return result
    } catch (error) {
      snapshot.clear()
      if (current.signal.aborted || /STALE_APP|APP_ACCESS|UNKNOWN_TOOL|NATIVE_|CONNECTION/.test(error.message)) handles.clear()
      throw error
    } finally {
      current = undefined
    }
  }

  // The consumer controls the pace. No queue, polling worker or retained
  // images remain when the loop exits. Recheck the exact target on each watch.
  flow.frames = async function* (target, { durationMs = 5000, maxFrames = 12 } = {}) {
    if (!target || Object.keys(target).some(k => !['app', 'windowId', 'vision', 'screenOnly', 'query'].includes(k))) {
      throw new Error('Expected a read-only frame target')
    }
    if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 15000 ||
        !Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 60) throw new Error('Invalid frame limits')
    const deadline = performance.now() + durationMs
    const request = { ...target, op: 'observe' }
    for (let i = 0; i < maxFrames; i++) {
      const remaining = Math.ceil(deadline - performance.now())
      if (remaining < 1) return
      if (i) request.timeoutMs = remaining
      const next = await flow(request)
      if (next.status === 'timeout') return
      if (!next.frame || !next.windowId) throw new Error('Choose exactly one window before streaming')
      Object.assign(request, { op: 'watch', windowId: next.windowId, frame: next.frame })
      yield next
    }
  }
  return flow
}

// For DSH program presets. Always resolve bindings from the active run_code call.
import { connect } from './connection.js'
import { run, validate } from './run.js'
import { prepareBatch, runBatch } from './batch.js'
import { compile } from './workflow.js'
import { Snapshot } from './snapshot.js'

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
    async approve(detail, signal) {
      const ask = getTools().ask_user_question
      if (!ask) return false
      const { answers } = await ask({ questions: [{ id: 'flow-review',
        question: 'Allow this desktop operation once? ' + JSON.stringify(detail),
        options: [{ label: 'Deny' }, { label: 'Allow once' }] }] })
      signal.throwIfAborted()
      const row = answers?.find(r => r.id === 'flow-review')
      return !row?.custom?.trim() && row?.selected?.length === 1 && row.selected[0] === 'Allow once'
    },
    plan: plan ?? (() => { throw new Error('For model planning use the standard preset or supply a chunk source') }),
  }
  async function flow(args) {
    args = compile(args)
    const steps = args.op === 'batch' ? prepareBatch(args) : undefined
    if (!steps) validate(args)
    if (args.op === 'history') return { runs: structuredClone(history) }
    if (args.op === 'stop') {
      current?.abort()
      return { stopping: !!current }
    }
    if (current) throw new Error('Another operation is running')
    current = new AbortController()
    try {
      const signal = AbortSignal.any([current.signal, AbortSignal.timeout(120000)])
      const scoped = steps && { ...driver, guard: { windows: [] } }
      const result = steps
        ? await runBatch(steps, (step, stats) => run(step, scoped, signal, stats), signal)
        : await run(args, driver, signal)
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

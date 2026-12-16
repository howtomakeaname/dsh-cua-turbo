// Test-only wrapper for the normal client worker. Only the PIDs of the
// disposable applications are eligible, even if the model asks for more.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply as start } from '../../src/client/worker.js'
export { inject } from '../../src/client/worker.js'

export const name = 'skydive-voice-test'
export function apply(ctx) {
  const { targets, root } = JSON.parse(process.env.SKYDIVE_TRIAL)
  if (!/^\/private\/tmp\/speech-office-[\w-]+$/.test(root) || !targets.every(id => /^\d+$/.test(id))) throw new Error('Invalid trial')
  const log = (event, fields) => appendFileSync(join(root, 'worker.jsonl'),
    JSON.stringify({ time: Date.now(), event, ...fields }) + '\n')
  ctx.tools.guard(exec => {
    if (exec.name === 'cua_flow') {
      const { op, app, mode } = exec.arguments
      const allowed = targets.includes(app) && mode !== 'drive' && !['apps', 'skydive', 'realtime'].includes(op)
      log('request', { op, allowed, target: targets.indexOf(app), items: exec.arguments.items?.length,
        replacements: exec.arguments.replacements?.length, table: !!exec.arguments.table })
      if (!allowed) return 'Use only the provided test window process IDs'
    } else if (exec.name === 'cua_run_code') {
      if (exec.arguments.sandbox_permissions) return 'No system input'
    } else if (exec.name !== 'cua') return 'Only desktop tasks'
  })
  ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'cua_flow') return
    const value = result.value
    log('receipt', { error: !!result.isError, status: value?.status, metrics: value?.metrics,
      ...(value?.table && { selection: { filters: value.table.applied, count: value.table.count,
        firstColumn: value.table.rows.map(row => row[0]), sums: value.table.sums } }),
      windows: value?.windows?.map(({title,bounds,isOnScreen,windowId}) => ({ title, bounds, isOnScreen, windowId })),
      ops: value?.trace?.map(t => t.op), ...(result.isError && { reason: String(
        result.error?.message ?? result.content?.[0]?.text ?? '').slice(0, 180) }) })
  })
  ctx.on('session/event', (_, event) => {
    if (event.type === 'tool/ptc-dispatch' && event.data.name === 'cua') {
      log('native', { method: event.data.arguments?.method, error: !!event.data.isError })
    }
    if (event.type === 'turn/end') log('end', { kind: event.data.reason.kind })
  })
  start(ctx)
}

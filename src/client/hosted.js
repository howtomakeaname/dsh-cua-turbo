// A top-level DSH tool invocation owns the panel. Keep window authorization,
// input dispatch and OS feedback on the same DSH connection as the host.
import { continuation } from './continuation.js'
import { evidence, windowTask } from './receipt.js'
import { randomUUID } from 'node:crypto'
import { metrics } from '../run.js'
import { createDesktop, launcher } from './controller.js'
import { startBackend } from './backend.js'

export function hostedClient(ctx, exec, base, { launch = launcher(), start = startBackend } = {}) {
  return (notify, lifetime) => {
    let fallback
    const backend = {
      async run(kind, text, signal, approve, progress) {
        if (kind === 'continuation') return continuation(ctx, exec.agent, text, signal)
        if (kind === 'window') {
          const receipts = evidence()
          const result = await windowTask(text, async args => {
            const stats = metrics()
            try { return await base.execute(args, signal, stats) }
            catch (error) {
              if (!stats.dispatched || signal.aborted) throw error
              return { status: 'failed', metrics: stats }
            }
          }, approve, signal)
          receipts.add(result)
          return { summary: receipts.summary }
        }
        if (kind === 'search' && ctx.tools.get('web_search', exec.agent) && !exec.toolStep) {
          const { results } = await ctx.tools.execute({ agent: exec.agent, signal, calls: [{
            type: 'tool-call', id: randomUUID(), name: 'web_search', arguments: JSON.stringify({ queries: [text] }),
          }] })
          const result = results[0]?.result
          if (result?.isError || !Array.isArray(result?.value?.sources)) throw new Error('Search unavailable')
          return result.value.sources
        }
        // A multi-app goal needs its own agent. Never start a recursive
        // followup on the DSH turn that is already running this panel.
        fallback ??= start(lifetime)
        return (await fallback).run(kind, text, signal, approve, progress)
      },
    }
    return createDesktop(notify, lifetime, {
      start: async () => backend,
      async open(app, query, signal) {
        // Ask DSH for the exact app before opening a search in that app.
        const target = await base.connect({ op: 'windows', app }, signal, metrics())
        if (!target.appHandle) throw new Error('Application unavailable')
        if (query) await launch(app, query, signal)
      },
    })
  }
}

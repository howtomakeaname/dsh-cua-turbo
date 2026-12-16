// Mounted only by macos.sh, never shipped in the plugin.
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'

export const name = 'flow-bench'
export const inject = ['agents', 'tools', 'llm', 'agentPresets']
const now = () => performance.now()
const percentiles = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(1)
  return { n: sorted.length, p50: at(.5), p95: at(.95) }
}

export function apply(ctx) {
  const path = realpathSync(process.env.FLOW_FIXTURE)
  assert.match(path, /\/\.local-bench\.\w+\/FlowBench\.app$/)
  assert.equal(realpathSync(process.env.DSH_HOME), join(path, '..', 'home'))
  const agents = new Set()
  const app = path
  const goal = 'Increase the counter by one'
  const sampleCount = Number(process.env.FLOW_SAMPLES ?? 12)
  assert.ok(Number.isInteger(sampleCount) && sampleCount >= 2 && sampleCount <= 50)

  // Only disposable sessions may answer the test application's exact prompt.
  ctx.on('user-questions/request', async (request, next) => {
    const [q] = request.questions
    if (!agents.has(request.agent) || request.questions.length !== 1) return next()
    if (q.id === 'cua-app-access' && q.intent?.subject?.name === 'FlowBench' ||
        q.id.startsWith('cua-flow-') && q.intent?.subject?.name === app && JSON.parse(q.detail).goal === goal) {
      return { answers: [{ id: q.id, selected: [q.intent.approve] }] }
    }
    return next()
  }, { global: true })

  let first, started, eventCount = 0
  ctx.on('cua/operation-submit', e => {
    if (e.method !== 'invoke') return
    eventCount++
    first ??= now() - started
  })
  // Use identical release times when comparing stream consumption and full buffering.
  const releases = [50, 350]
  async function* tokens() {
    const start = now()
    await delay(releases[0])
    yield { type: 'text-delta', index: 0, text: 'find Increment\n' }
    await delay(Math.max(0, start + releases[1] - now()))
    yield { type: 'text-delta', index: 0, text: 'done\n' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  ctx.on('llm/stream', (options, next) => {
    if (options.provider !== 'flow-fixture') return next()
    return tokens()
  })

  async function launch(preset) {
    const owner = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd() },
      ...(preset && { setup: async scope => { await ctx.agentPresets.mount(scope, preset) } }) })
    agents.add(owner.agent)
    return owner
  }
  async function send({ agent }, name, args) {
    const { results } = await ctx.tools.execute({ agent, signal: AbortSignal.timeout(20000),
      calls: [{ type: 'tool-call', name, id: randomUUID(), arguments: JSON.stringify(args) }] })
    const result = results[0].result
    if (result.isError) throw new Error(result.error.message)
    return result.value
  }
  async function bench() {
    if (process.env.FLOW_SEED_ONLINE === '1') {
      const { isolated } = await import('./realtime/isolated.js')
      const owner = await launch()
      try { await isolated(ctx, owner.agent, app) } finally { await owner.dispose() }
      return
    }
    const standard = await launch()
    const plugin = await launch()
    const direct = await launch('direct')
    const ptc = await launch()
    try {
      const flow = args => send(plugin, 'cua_flow', args)
      const program = async code => (await send(standard, 'cua_run_code',
        { code, description: 'Read and increment the test counter' })).logs.join('')
      const { transport, caps } = await flow({ op: 'status' })
      const native = args => send(direct, 'cua_flow', args)
      assert.equal((await native({ op: 'status' })).transport, 'cua')
      assert.equal(caps.sessionLocked, false)
      assert.ok(caps.permissions.accessibility)
      const { windows } = await flow({ op: 'windows', app })
      const target = windows.find(w => w.title === 'Flow Bench')
      assert.equal(target?.appName, 'FlowBench')
      const { windowId } = target
      await program(`var testApp = await cua.getApp(${JSON.stringify(app)}); var win = await testApp.getWindow(${JSON.stringify(windowId)})`)
      const url = JSON.stringify(new URL('../src/ptc.js', import.meta.url).href)
      const ptcResult = await send(ptc, 'cua_run_code', { description: 'Test program bindings',
        code: `var {connectFlow}=await import(${url}); var flow = connectFlow(()=>tools);
          inspect(JSON.stringify(await flow(${JSON.stringify({ op: 'observe', app, windowId })})))` })
      assert.match(ptcResult.logs.join(''), /Count 0/)
      const read = 'await win.getAccessibilityTree({maxElements:1200,maxDepth:32})'
      let view = await flow({ op: 'observe', app, windowId })
      assert.match(view.tree, /Count 0/)
      const unchanged = await flow({ op: 'observe', app, windowId, frame: view.frame })
      assert.equal(unchanged.changed, false)
      const fullBytes = Buffer.byteLength(JSON.stringify(view))
      const unchangedBytes = Buffer.byteLength(JSON.stringify(unchanged))
      const guide = await flow({ op: 'act', app, windowId, mode: 'guide', plan: 'find Increment' })
      assert.ok(guide.trace[0].marker?.x > 0 && guide.trace[0].marker?.y > 0)
      const field = /\[(\d+)\] AXTextField/.exec(view.tree)?.[1]
      assert.ok(field)
      const edited = await native({ op: 'act', app, windowId, mode: 'background',
        plan: 'set ' + field + ' Local check', until: 'Local check' })
      assert.equal(edited.status, 'matched')
      const preview = await flow({ op: 'act', app, windowId, plan: 'find Increment' })
      assert.equal(preview.metrics.dispatched, 0)
      if (caps.permissions.screenRecording) {
        const shot = await flow({ op: 'observe', app, windowId, screenOnly: true })
        assert.ok(shot.image?.attachment?.bytes)
      }
      const results = {}
      let count = 0
      for (let i = -1; i < sampleCount; i++) {
        const order = ['builtinFresh', 'flowFresh', 'builtinRetained', 'flowLinked', 'directFresh', 'directLinked', 'buffered', 'streamed', 'directStreamed']
        if (i % 2 === 0) order.reverse()
        for (const kind of order) {
          const use = kind.startsWith('direct') ? native : flow
          const linked = kind.endsWith('Linked')
          const before = eventCount
          const until = 'Count ' + (++count)
          const streaming = kind === 'streamed' || kind === 'directStreamed'
          const builtin = kind.startsWith('builtin') || kind === 'buffered'
          // Each timed action starts with a current observation available to both sides.
          if (builtin) await program('var priorTree = ' + read + '; inspect(priorTree)')
          else view = await use({ op: 'observe', app, windowId })
          first = undefined
          started = now()
          let tree
          if (builtin) {
            if (kind === 'buffered') for await (const chunk of tokens()) void chunk
            tree = await program(`{
              const tree = ${kind === 'builtinRetained' ? 'priorTree' : read}
              const id = /\\[([0-9]+)\\] AXButton "Increment"/.exec(tree)?.[1]
              if (!id || !(await win.invoke(id)).dispatched) throw Error("dispatch failed")
              inspect(${read})
            }`)
          } else {
            const r = await use({ app, windowId, mode: 'background', until, frame: view.frame,
              ...(streaming ? { op: 'task', goal } : { op: 'act', plan: 'find Increment', ...(linked && { reuseMs: 500 }) }) })
            assert.equal(r.status, 'matched')
            assert.equal(r.metrics.reused, Number(linked))
            if (kind === 'flowFresh' || kind === 'flowLinked') assert.equal(r.metrics.combined, 1)
            tree = r.tree
          }
          const total = now() - started
          assert.ok(tree.includes(until))
          assert.equal(eventCount - before, 1)
          assert.ok(first > 0)
          if (i >= 0) (results[kind] ??= []).push({ first, total })
        }
      }
      const timing = Object.fromEntries(Object.entries(results).map(([key, rows]) =>
        [key, { firstMs: percentiles(rows.map(r => r.first)), totalMs: percentiles(rows.map(r => r.total)) }]))
      console.log(JSON.stringify({ transport, count, releases, fullBytes, unchangedBytes, timing }, null, 2))
      if (process.env.FLOW_REALTIME === '1') {
        const { smoke } = await import('./realtime/smoke.js')
        for (const preset of [undefined, 'direct']) {
          const owner = await launch(preset)
          try {
            await smoke(ctx, owner.agent, { app, windowId, mode: 'background' }, count++, caps.permissions.screenRecording)
          } finally { await owner.dispose() }
        }
      }
    } finally {
      await Promise.all([standard.dispose(), plugin.dispose(), direct.dispose(), ptc.dispose()])
    }
  }
  setTimeout(() => bench().then(() => process.exit(0), e => { console.error(e); process.exit(1) }), 700)
}

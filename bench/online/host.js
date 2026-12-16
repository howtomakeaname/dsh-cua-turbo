import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { trial, suites, prompt, macroPrompt } from './cases.js'
import { measure } from './measure.js'
import { score } from './report.js'
import { groupOrder, interactionPrompt, registerElements, tasks as deskTasks, tools as deskTools } from './interaction.js'

export const name = 'online-bench'
export const inject = ['agents', 'tools', 'llm', 'agentDefaultModel']
const now = () => performance.now()
const inputs = new Set(['invoke', 'click', 'setValue', 'selectText', 'typeText'])
const allowed = new Set([...inputs, 'getCapabilities', 'getApp', 'listWindows', 'getState', 'screenshot', 'listActions'])

export function apply(ctx) {
  const work = dirname(realpathSync(process.env.DSH_HOME))
  assert.match(work, /^\/private\/tmp\/desk-trial\.\w+$/)
  assert.equal(realpathSync(process.cwd()), join(work, 'empty'))
  const app = join(work, 'FlowDesk.app')
  const file = join(work, 'state.json')
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  const route = ctx.agentDefaultModel.currentSelection()
  assert.equal(route.provider, 'deepseek-official')
  const suite = process.env.FLOW_SUITE ?? 'stream'
  const interaction = suite === 'interaction'
  assert.ok(interaction || ['stream', 'mixed', 'release', 'macro', 'macroPulse'].includes(suite))
  const repetitions = Number(process.env.FLOW_TRIALS ?? 3)
  assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 5)
  let current
  if (interaction) registerElements(ctx, work, () => current)

  ctx.on('user-questions/request', async (req, next) => {
    if (!current || current.agent !== req.agent || req.questions.length !== 1) return next()
    const [q] = req.questions
    if ((q.id === 'cua-app-access' && q.intent?.subject?.name === 'FlowDesk') ||
        (q.id.startsWith('cua-flow-') && q.intent?.subject?.name === app && JSON.parse(q.detail).mode === 'background')) {
      return { answers: [{ id: q.id, selected: [q.intent.approve] }] }
    }
    throw new Error('Outside the test window')
  }, { global: true })

  ctx.tools.guard(exec => {
    if (!current || exec.agent !== current.agent) return 'Outside trial'
    const args = exec.arguments
    if (interaction && current.row.group === 'elements') {
      return exec.name === deskTools.elements ? undefined : 'Only the assigned element tool is available'
    }
    if (interaction && current.row.group === 'flow' && exec.name === 'cua_run_code' &&
        current.row.tools.at(-1) !== 'cua_flow') return 'Use the assigned tool'
    if (exec.name === 'cua') {
      if (!allowed.has(args.method) || args.params.useSystemInput ||
          (args.method === 'getApp' && args.params.selector !== app)) return 'Use only the provided test app and AX methods'
      return
    }
    if (exec.name === 'cua_flow' && current.row.group === 'flow' && args.app === app &&
        !args.vision && !args.screenOnly && args.mode !== 'drive') return
    if (exec.name === 'cua_run_code') {
      // The installed plugin can invoke its packaged executor through the program bridge.
      const url = JSON.stringify(new URL('../../src/single.js', import.meta.url).href)
      const prefix = '{const mod=await import(' + url + ').catch(()=>null);'
      // Local benchmark fix: the plugin also inlines connect() from src/connection.js;
      // its error text contains the word "process ID", which trips the generic scan below.
      const connectPrefix = 'inspect(JSON.stringify(await (async function connect(request, call) {'
      if (current.row.group === 'flow' && current.row.tools.at(-1) === 'cua_flow' &&
          (args.code?.startsWith(prefix) || args.code?.startsWith(connectPrefix)) && !args.sandbox_permissions) return
      if (typeof args.code !== 'string' || args.sandbox_permissions ||
          /\b(import|require|process|eval|Function|fetch|WebSocket|globalThis)\b/.test(args.code)) return 'Only the CUA API is available'
      return
    }
    return 'Use only the assigned computer-use tool'
  })

  measure(ctx, () => current, inputs)

  async function run(group, spec, pair) {
    const nonce = randomUUID()
    writeFileSync(join(work, 'next'), JSON.stringify({ ...spec, nonce }))
    renameSync(join(work, 'next'), join(work, 'trial.json'))
    for (let i = 0; i < 100 && (!existsSync(file) || read().nonce !== nonce); i++) await delay(40)
    assert.equal(read().nonce, nonce)
    assert.equal(read().events, 0)
    const owner = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd() },
      agentOptions: { ...route, reasoningEffort: 'off', maxTokens: 2048 },
      setup(scope) {
        scope.tools.restrict({ allow: group === 'builtin' ? [] : [deskTools[group]] })
      },
    })
    const agent = owner.agent
    const row = { group, task: spec.task, pair, firstMs: null, totalMs: null, inputs: [], reads: 0,
      tools: [], models: 0, plans: 0, errors: [], end: 'missing', claimed: false, verified: false }
    const timer = setTimeout(() => agent.cancel({ kind: 'hook', reason: 'trial timeout' }), 60000)
    try {
      const tools = ctx.tools.getAll(agent).map(t => t.name)
      assert.ok(tools.includes('cua_run_code'), tools.join(','))
      const text = interaction ? interactionPrompt(spec, app, group)
        : (suite === 'macro' || suite === 'macroPulse') && group === 'flow'
          ? macroPrompt(spec, app, suite === 'macroPulse') : prompt(spec, app, group)
      const message = { role: 'user', id: randomUUID(), source: { kind: 'user' },
        content: [{ type: 'text', text }] }
      current = { agent, receipt: spec.until, start: now(), row }
      const submitted = Date.now()
      agent.followup(message)
      await agent.whenIdle()
      row.totalMs = Math.round(now() - current.start)
      await delay(75)
      const state = read()
      assert.equal(state.nonce, nonce)
      if (interaction) {
        const ok = row.tools.length > 0 && row.tools.every(t => t === deskTools[group])
        const elapsed = at => at === undefined ? null : at - submitted
        const result = { group, task: spec.task, pair, firstChangeMs: elapsed(state.firstChange),
          receiptMs: elapsed(state.firstSuccess), totalMs: row.totalMs, tools: row.tools.length,
          models: row.models, events: state.events, attempts: state.attempts, mistakes: state.mistakes,
          errors: row.errors.length, claimed: row.claimed, end: row.end, correct: state.correct,
          success: ok && state.correct && state.attempts === 1 && !state.mistakes && row.end === 'completed' }
        console.log('INTERACTION ' + JSON.stringify(result))
      } else {
        Object.assign(row, score(row, state))
        console.log('TRIAL ' + JSON.stringify(row))
      }
      if (row.end === 'error' && !row.models) throw new Error('Model route unavailable')
    } finally {
      clearTimeout(timer)
      current = undefined
      await owner.dispose()
    }
  }

  async function main() {
    console.log('ROUTE ' + JSON.stringify({ ...route, reasoningEffort: 'off', repetitions, suite }))
    for (let i = 0; i < repetitions; i++) {
      for (const [j, task] of (interaction ? deskTasks : suites[suite]).entries()) {
        const spec = trial(task, i, suite)
        const order = interaction ? groupOrder(i, j) : (i + j) % 2 ? ['flow', 'builtin'] : ['builtin', 'flow']
        for (const group of order) await run(group, spec, i + 1)
      }
    }
  }
  setTimeout(() => main().then(() => process.exit(0), e => { console.error(e); process.exit(1) }), 700)
}

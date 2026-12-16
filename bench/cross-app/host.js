import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { waitForSetup } from '../apps/host.js'
import { uniqueSaveControl } from '../apps/tasks.js'
import { measure } from '../online/measure.js'
import { score } from '../online/report.js'
import { grade, tasks, request, validateInitial } from './cases.js'
import { openApp } from './desktop.js'

export const name = 'cross-app-bench'
export const inject = ['agents', 'tools', 'llm', 'agentDefaultModel']
const limits = { models: 60, tools: 40, timeout: 120000 }
const inputs = new Set([
  'pressKey',
  'typeText',
  'setValue',
  'paste',
  'selectText',
  'invoke',
  'click',
  'performAction',
  'scroll',
])
const documents = new Set(['writer', 'calc'])

export function guard(exec, trial) {
  if (!trial || exec.agent !== trial.agent) return 'Outside active trial'
  const a = exec.arguments,
    { row, targets, handles, states } = trial
  if (exec.name === 'cua_flow' && row.group === 'flow') {
    const children = a.op === 'batch' ? a.steps : [a]
    if (
      Array.isArray(children) &&
      children.every(
        (x) =>
          targets.has(x.app) &&
          (!x.windowId || x.windowId === targets.get(x.app).windowId) &&
          !x.vision &&
          !x.screenOnly &&
          (!['drive', 'guide'].includes(x.mode) ||
            (trial.activate && x.op === 'act' && x.mode === 'drive' && x.plan === 'activate')) &&
          ['windows', 'observe', 'apply', 'act', 'watch', 'task'].includes(x.op),
      )
    )
      return
  }
  if (exec.name === 'cua_run_code' && !a.sandbox_permissions && typeof a.code === 'string') {
    if (row.group === 'flow' && (trial.check || row.tools.at(-1) === 'cua_flow')) return
    if (
      row.group === 'builtin' &&
      !/\b(import|require|process|eval|Function|fetch|WebSocket|globalThis|XMLHttpRequest)\b/.test(a.code)
    )
      return
  }
  if (exec.name !== 'cua') return 'Use only the assigned desktop tool'
  const { method, params: p = {} } = a
  if (p.useSystemInput) return 'Background only'
  if (['getCapabilities', 'getActionSchema'].includes(method)) return
  if (method === 'getApp' && targets.has(p.selector)) return
  const app = handles.get(p.appHandle)
  if (!app || (p.windowId && p.windowId !== app.windowId)) return 'Use assigned process and window only'
  if (trial.activate && method === 'activate') return
  if (['listWindows', 'listActions', 'show'].includes(method)) return
  // Each handle belongs to a fresh, dedicated single-document process.
  if (method === 'getState') return
  const state = p.snapshotId ? trial.snapshots.get(p.snapshotId) : states.get(p.appHandle)
  if (
    app.task === 'text' ||
    state?.windowId !== app.windowId ||
    (p.snapshotId && (state.snapshotId !== p.snapshotId || state.appHandle !== p.appHandle))
  )
    return 'Read the writable window first'
  const rowText = state.tree.split('\n').find((r) => r.includes('[' + p.elementId + '] AX')) ?? ''
  if (
    trial.activate &&
    method === 'performAction' &&
    ['AXRaise', 'Raise'].includes(p.action) &&
    p.snapshotId &&
    /\] AXWindow\b/.test(rowText)
  )
    return
  if (
    app.task === 'web' &&
    method === 'setValue' &&
    p.snapshotId &&
    /\] AXCheckBox\b[^"]*"(Screen|Captions|Catering)"/.test(rowText) &&
    [0, 1, '0', '1', true, false].includes(p.value)
  )
    return
  if (method === 'pressKey' && state.focusedWindowId === app.windowId) {
    const mods = (p.modifiers ?? []).join(','),
      key = p.key.toLowerCase()
    if (documents.has(app.task) && mods === 'command' && ['s', 'a', 'z'].includes(key)) return
    if (
      documents.has(app.task) &&
      ['', 'shift', 'command', 'command,shift', 'shift,command'].includes(mods) &&
      /^(?:home|end|(?:arrow)?(?:left|right|up|down))$/.test(key)
    )
      return
    if (
      documents.has(app.task) &&
      !mods &&
      /^(?:enter|return|tab|escape|backspace|delete|forwarddelete)$/.test(key)
    )
      return
  }
  if (documents.has(app.task) && method === 'click' && p.windowId === app.windowId && p.relative && !p.elementId)
    return
  const value = p.text ?? p.value
  if (['typeText', 'paste', 'setValue', 'selectText'].includes(method) && !p.format && typeof value === 'string') {
    if (method === 'setValue' || method === 'selectText') {
      if (!p.snapshotId || !/\] AXText(?:Field|Area)\b/.test(rowText)) return 'Current field required'
    } else if (state.focusedWindowId !== app.windowId) return 'Check focused window'
    if (
      app.task === 'calc' &&
      /^[0-9a-zA-Z=.,;:*()+$\n\t \-]{1,256}$/.test(value) &&
      !/DDE|HYPERLINK|WEBSERVICE|https?/i.test(value)
    )
      return
    if (app.task === 'writer' && value.length <= 2048) return
    if (
      app.task === 'web' &&
      value.length <= 120 &&
      !/[\r\n]/.test(value) &&
      (method === 'setValue'
        ? /"(Project|Host|Guests|Room|Time)"/.test(rowText)
        : /AXTextField focused\b[^"\n]*"(Project|Host|Guests|Room|Time)"/.test(state.tree))
    )
      return
  }
  if (['invoke', 'click', 'performAction'].includes(method) && p.snapshotId && p.elementId) {
    if (method === 'performAction' && !['Press', 'AXPress'].includes(p.action)) return 'Primary action only'
    if (
      app.task === 'web' &&
      /\] AX(?:Button|CheckBox|TextField)\b[^"]*"(Review|Book|Screen|Captions|Catering|Project|Host|Guests|Room|Time)"/.test(
        rowText,
      )
    )
      return
    if (
      documents.has(app.task) &&
      (uniqueSaveControl(rowText, state.tree) || /\] AX(TextArea|Cell|TextField)\b/.test(rowText))
    )
      return
  }
  return 'Outside task controls'
}

export function apply(ctx) {
  const work = dirname(realpathSync(process.env.DSH_HOME))
  assert.match(work, /^\/private\/tmp\/desktop-apps\.\w+$/)
  assert.equal(realpathSync(process.cwd()), join(work, 'empty'))
  const route = ctx.agentDefaultModel.currentSelection()
  const check = process.env.FLOW_CLIPBOARD_CHECK === '1'
  if (check)
    ctx.on('llm/stream', () => {
      throw new Error('No model in clipboard checks')
    })
  else assert.equal(route.provider, 'deepseek-official')
  const activate = process.env.FLOW_ACTIVATE === '1'
  const labeled = process.env.FLOW_LABELED === '1'
  const repetitions = Number(process.env.FLOW_TRIALS ?? 2)
  const offset = Number(process.env.FLOW_VARIANT_OFFSET ?? 0)
  const selected = process.env.FLOW_ONLY?.split(',') ?? ['bulletin', 'booking', 'freight']
  const groups = process.env.FLOW_GROUPS?.split(',') ?? ['builtin', 'flow']
  assert.ok(groups.every((g) => ['builtin', 'flow'].includes(g)) && new Set(groups).size === groups.length)
  assert.ok(selected.every((k) => Object.hasOwn(tasks, k)) && new Set(selected).size === selected.length)
  assert.ok(
    Number.isInteger(repetitions) &&
      Number.isInteger(offset) &&
      offset >= 0 &&
      repetitions > 0 &&
      offset + repetitions <= 6,
  )
  let current, observer
  const targets = new Map()
  measure(ctx, () => current, inputs, limits)
  ctx.tools.guard((exec) => {
    if (observer && exec.agent === observer) return
    const reason = guard(exec, current)
    if (!reason && check && exec.name === 'cua' && exec.arguments.method === 'paste') {
      current.row.simulatedFailures = (current.row.simulatedFailures ?? 0) + 1
      return 'CLIPBOARD_UNAVAILABLE: Existing clipboard formats could not be preserved'
    }
    if (reason && current && exec.agent === current.agent) {
      const key = exec.name === 'cua' ? exec.arguments.method : exec.name
      current.row.denied.push(key)
    }
    return reason
  })
  ctx.on(
    'user-questions/request',
    async (req, next) => {
      if (req.agent !== current?.agent && req.agent !== observer) return next()
      const [q] = req.questions
      const subject = q?.intent?.subject?.name
      const authorized =
        q?.id === 'cua-app-access' &&
        [...targets.values()].some(
          (app) => app.name === subject || (app.task === 'text' && subject === '文本编辑'),
        )
      const review = q?.id?.startsWith('cua-flow-') && targets.has(subject) ? JSON.parse(q.detail) : null
      if (
        req.questions.length === 1 &&
        (authorized ||
          review?.mode === 'background' ||
          (activate && review?.mode === 'drive' && review.step?.op === 'activate'))
      ) {
        return { answers: [{ id: q.id, selected: [q.intent.approve] }] }
      }
      throw new Error('Outside assigned task')
    },
    { global: true },
  )
  ctx.on('tools/result', (exec, r) => {
    if (!current || exec.agent !== current.agent || exec.name !== 'cua' || r.isError) return
    const { method, params: p } = exec.arguments,
      { row, handles, states } = current
    if (method === 'getApp') handles.set(r.value.appHandle, targets.get(p.selector))
    if (method === 'getState' && r.value?.windowId) {
      const app = handles.get(p.appHandle)
      states.set(p.appHandle, r.value)
      // Native PTC maintains separate app and window snapshots. Bind each
      // ID to the actual handle it came from, even after a second read.
      if (r.value.snapshotId) {
        const cache = current.snapshots
        cache.set(r.value.snapshotId, { ...r.value, appHandle: p.appHandle })
        if (cache.size > 12) cache.delete(cache.keys().next().value)
      }
      if (app)
        row.focus[app.index] ??= {
          window: r.value.focusedWindowId === app.windowId,
          ...(app.task === 'calc' && {
            grid: /AXTable focused\b/.test(r.value.tree),
            cell: /AXTextField focused\b[^"\n]*"A1"/.test(r.value.tree),
          }),
        }
    }
    if (inputs.has(method) && r.value?.dispatched === true) {
      row.lastReceiptMs = Math.round(performance.now() - current.start)
      row.firstReceiptMs ??= row.lastReceiptMs
      const app = handles.get(p.appHandle)
      const line =
        (p.snapshotId ? current.snapshots.get(p.snapshotId) : states.get(p.appHandle))?.tree
          .split('\n')
          .find((l) => l.includes('[' + p.elementId + '] AX')) ?? ''
      if (
        documents.has(app?.task) &&
        ((method === 'pressKey' && p.key?.toLowerCase() === 's' && p.modifiers?.join() === 'command') ||
          (['invoke', 'click', 'performAction'].includes(method) &&
            uniqueSaveControl(line, states.get(p.appHandle).tree)))
      ) {
        row.saves[app.index]++
        row.lastSaveMs = row.lastReceiptMs
      }
    }
  })
  async function inspect(code) {
    const { results } = await ctx.tools.execute({
      agent: observer,
      signal: AbortSignal.timeout(15000),
      calls: [
        {
          type: 'tool-call',
          id: randomUUID(),
          name: 'cua_run_code',
          arguments: JSON.stringify({ code, description: 'Check isolated windows' }),
        },
      ],
    })
    const r = results[0].result
    if (r.isError) throw new Error(r.error.message)
    return r.value.logs.join('').trim()
  }

  async function prepare(app, spec) {
    const setup = 'var a=await cua.getApp(' + JSON.stringify(app.selector) + ');'
    const windowId = await waitForSetup(
      'No unique temporary window',
      async () => {
        const windows = JSON.parse(
          await inspect(
            setup + 'inspect(JSON.stringify((await a.getWindows()).filter(w=>w.isOnScreen&&w.title)))',
          ),
        )
        return windows.length === 1 && windows[0].title.includes(spec.documentName) && windows[0].windowId
      },
      { timeoutMs: 18000 },
    )
    app.windowId = windowId
    await waitForSetup('Missing UI content in ' + spec.task, async () => {
      const tree = await inspect(
        setup +
          'var w=await a.getWindow(' +
          JSON.stringify(windowId) +
          ');inspect((await w.getAccessibilityTree()).slice(0,12000))',
      )
      return spec.task === 'calc'
        ? tree.includes('AXTable') && tree.includes('"A1"')
        : tree.includes(spec.task === 'web' ? 'Review' : spec.original[0])
    })
  }
  async function trial(task, pair, group) {
    const dir = mkdtempSync(join(work, 'trial-'))
    const spec = tasks[task](pair - 1 + offset, { labeled })
    const session = () => ({ sessionId: randomUUID(), meta: { cwd: process.cwd() } })
    const probe = await ctx.agents.create(session())
    observer = probe.agent
    let owner, timer
    const apps = []
    try {
      console.log('START', task, pair, group)
      for (const [index, part] of spec.parts.entries()) {
        const app = await openApp(join(dir, String(index)), part)
        Object.assign(app, { index, task: part.task })
        apps.push(app)
        targets.set(app.selector, app)
        await prepare(app, part)
      }
      const snapshot = () => Promise.all(apps.map((app) => app.inspect()))
      const initial = await snapshot()
      validateInitial(spec, initial)
      owner = await ctx.agents.create({
        ...session(),
        agentOptions: { ...route, reasoningEffort: 'off', maxTokens: 2048 },
        setup(scope) {
          scope.tools.restrict({ allow: group === 'flow' ? ['cua_flow'] : [] })
        },
      })
      const { agent } = owner
      const row = {
        group,
        task,
        pair,
        firstMs: null,
        firstReceiptMs: null,
        totalMs: null,
        inputs: [],
        reads: 0,
        tools: [],
        ops: [],
        models: 0,
        plans: 0,
        errors: [],
        denied: [],
        end: 'missing',
        claimed: false,
        verified: false,
        focus: apps.map(() => null),
        saves: apps.map(() => 0),
        requiredSaves: apps.filter((a) => documents.has(a.task)).length,
      }
      const text = request(spec, apps, group, { activate })
      const message = {
        role: 'user',
        id: randomUUID(),
        source: { kind: 'user' },
        content: [{ type: 'text', text }],
      }
      // Focus can change between trials. Retry only before the agent
      // starts. Keep a run with missing focus in the denominator.
      const calc = apps.find((app) => app.task === 'calc')
      if (calc) {
        const setup = 'var a=await cua.getApp(' + JSON.stringify(calc.selector) + ');'
        for (let n = 0; n < 3; n++) {
          await inspect(setup + 'await a.activate();inspect("ready")')
          await delay(600)
          const tree = await inspect(
            setup +
              'var w=await a.getWindow(' +
              JSON.stringify(calc.windowId) +
              ');inspect((await w.getAccessibilityTree()).slice(0,12000))',
          )
          row.preflightFocus = /AXTable focused\b/.test(tree) && /AXTextField focused\b[^"\n]*"A1"/.test(tree)
          if (row.preflightFocus) break
        }
      }
      timer = setTimeout(() => agent.cancel({ kind: 'hook', reason: 'trial timeout' }), limits.timeout)
      current = {
        check,
        agent,
        activate,
        targets,
        handles: new Map(),
        states: new Map(),
        snapshots: new Map(),
        row,
        receipt: '__independent__',
        start: performance.now(),
      }
      if (check) {
        const steps = apps.slice(1).map(({ selector: app, windowId, index }) => {
          const { original, expected } = spec.parts[index]
          // Exercise both a compiled paragraph edit and a manual whole-text
          // paste. The online trials never receive these deterministic steps.
          if (index === 2) {
            const plan = 'key cmd+a\npaste-json ' + JSON.stringify(expected.join('\n')) + '\nkey cmd+s'
            return { op: 'act', app, windowId, plan }
          }
          return {
            op: 'apply',
            app,
            windowId,
            replacements: original.flatMap((line, j) => (line === expected[j] ? [] : [[line, expected[j]]])),
          }
        })
        async function send(args) {
          const { results } = await ctx.tools.execute({
            agent,
            signal: AbortSignal.timeout(30000),
            calls: [{ type: 'tool-call', id: randomUUID(), name: 'cua_flow', arguments: JSON.stringify(args) }],
          })
          const result = results[0].result
          if (result.isError) throw new Error(result.error.message)
          return result.value
        }
        if (activate) {
          for (const step of steps) {
            const { app, windowId } = step
            await send({ op: 'act', mode: 'drive', plan: 'activate', app, windowId })
            await delay(450)
            const result = await send({ ...step, mode: 'background' })
            console.log('FOREGROUND', step.op, result.status, result.saveReadback, row.simulatedFailures)
            if (result.saveReadback !== 'unchanged-after-shortcut')
              throw new Error('Unexpected stop ' + result.status)
          }
        } else {
          const result = await send({ op: 'batch', mode: 'background', steps })
          if (result.stoppedAt)
            throw new Error('Unexpected stop ' + result.status + ' on step ' + result.stoppedAt)
        }
      } else {
        agent.followup(message)
        await agent.whenIdle()
      }
      row.totalMs = Math.round(performance.now() - current.start)
      clearTimeout(timer)
      current = undefined
      await delay(650)
      const verdict = grade(spec, initial, await snapshot())
      const attempts = row.saves.reduce((a, b) => a + b, 0)
      const mistakes = apps.filter((a, k) => documents.has(a.task) && row.saves[k] !== 1).length
      if (check) {
        assert.ok(verdict.correct && !mistakes && row.simulatedFailures === 2 && !row.models)
        console.log(
          'CHECK',
          JSON.stringify({
            simulatedFailures: row.simulatedFailures,
            models: row.models,
            saves: row.saves,
            ...verdict,
          }),
        )
        return
      }
      Object.assign(
        row,
        verdict,
        { verified: verdict.correct },
        score(row, { correct: verdict.correct, attempts, mistakes }),
      )
      console.log('TRIAL ' + JSON.stringify(row))
    } finally {
      clearTimeout(timer)
      current = observer = undefined
      targets.clear()
      const closed = await Promise.allSettled([owner?.dispose(), probe.dispose(), ...apps.map((a) => a.close())])
      const failure = closed.find((x) => x.status === 'rejected')
      if (failure) throw failure.reason
      rmSync(dir, { recursive: true, force: true })
    }
  }
  async function main() {
    if (check) return trial('bulletin', 1, 'flow')
    console.log(
      'ROUTE ' +
        JSON.stringify({
          ...route,
          suite: 'cross-app',
          activate,
          labeled,
          tasks: selected,
          repetitions,
          groups,
          offset,
          limits,
          pointer: process.env.FLOW_POINTER,
          reasoningEffort: 'off',
        }),
    )
    for (let pair = 1; pair <= repetitions; pair++)
      for (const [j, task] of selected.entries()) {
        for (const group of (pair + j) % 2 === 1 ? groups : groups.toReversed()) await trial(task, pair, group)
      }
  }
  setTimeout(
    () =>
      main().then(
        () => process.exit(0),
        (e) => {
          console.error(e)
          process.exit(1)
        },
      ),
    750,
  )
}

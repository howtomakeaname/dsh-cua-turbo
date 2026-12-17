import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isEnd, limits, parsePlan, shortcut } from './commands.js'
import { connect } from './connection.js'
import { describe, dialogClosed, hasListItem, locate, menuCommand, postcondition, readField, rebind } from './controls.js'
import { preflightReplace, replaceLines, visibleParagraphs } from './paragraphs.js'
import { decode } from './stream.js'
import { formGoal } from './workflow.js'
import { evaluateTable, parseTable, validateTable } from './table.js'
import { contains, containsVisible, grid, hasFindable, publicFrame, resolve, satisfies, Surface } from './surface.js'

const now = () => performance.now()
export const PROGRAM_PROTOCOL = 1
const modes = ['preview', 'guide', 'background', 'drive']
const operations = ['status', 'apps', 'windows', 'observe', 'watch', 'act', 'task', 'stop', 'history']
const options = ['op', 'app', 'windowId', 'mode', 'plan', 'goal', 'until', 'frame', 'query', 'vision', 'screenOnly', 'rounds', 'timeoutMs', 'reuseMs', 'table', 'includeMenus', 'sameSnapshot']
const triggers = new Set(['find', 'invoke', 'click', 'menu', 'save'])
const passive = new Set(['done', 'refresh', 'wait', 'expect', 'show'])

// An edit followed by a submit action (including a trailing done, wait or
// refresh) must be confirmed by text outside editable controls. Planner steps
// are not known up front, so any final receipt for a planner task needs the
// same independent evidence. A lone typed value may still confirm itself.
function submits(steps) {
  if (!steps) return true
  const actions = steps.filter(step => !passive.has(step.op))
  const last = actions.at(-1)
  if (!last) return false
  if (last.op === 'key') {
    if (['return', 'enter'].includes(last.key)) return true
    if (last.mods?.includes('command') && ['s', 'return', 'enter'].includes(last.key)) return true
  }
  return actions.length > 1 && triggers.has(last.op)
}

export function validate(args) {
  if (!args || !operations.includes(args.op) || Object.keys(args).some(k => !options.includes(k))) {
    throw new Error('Invalid operation or unknown parameter. Use op=status|apps|windows|observe|watch|act|apply|task|history|stop')
  }
  for (const key of ['app', 'windowId', 'goal', 'until', 'frame', 'query']) {
    const value = args[key]
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 2048 || value.includes('\0'))) {
      throw new Error('Invalid ' + key)
    }
  }
  if (!['status', 'stop', 'history', 'apps'].includes(args.op) && !args.app) throw new Error('An app is required')
  if (args.mode !== undefined && !modes.includes(args.mode)) throw new Error('Invalid mode')
  if (args.vision !== undefined && typeof args.vision !== 'boolean') throw new Error('Invalid vision flag')
  if (args.includeMenus !== undefined && typeof args.includeMenus !== 'boolean') throw new Error('Invalid includeMenus flag')
  if (args.sameSnapshot !== undefined && typeof args.sameSnapshot !== 'boolean') throw new Error('Invalid sameSnapshot flag')
  if (args.sameSnapshot && (args.op !== 'act' || args.mode !== 'background' || args.vision || args.screenOnly || args.includeMenus)) {
    throw new Error('sameSnapshot is only for a fixed background act plan')
  }
  if (args.includeMenus) {
    if (!['observe', 'act'].includes(args.op) || args.screenOnly || args.table || args.reuseMs) {
      throw new Error('Use includeMenus with a fresh AX observe or act')
    }
    if (args.op === 'act') {
      const steps = parsePlan(args.plan)
      if (!args.frame || steps.length !== 1 || steps[0].op !== 'invoke') {
        throw new Error('Observe with includeMenus first. Supply its frame and one invoke ID')
      }
    }
  }
  if (args.screenOnly !== undefined && typeof args.screenOnly !== 'boolean') throw new Error('Invalid screenOnly flag')
  if (args.screenOnly && (args.until || args.query)) throw new Error('Screen-only observations cannot match AX text')
  if (args.table !== undefined) {
    if (args.op !== 'observe' || args.query || args.screenOnly || args.vision) throw new Error('Use table only on an unfiltered AX observation')
    validateTable(args.table)
  }
  for (const [key, max] of [['reuseMs', 500], ['rounds', 12], ['timeoutMs', 15000]]) {
    if (args[key] !== undefined && (!Number.isInteger(args[key]) || args[key] < 1 || args[key] > max)) {
      throw new Error('Expected ' + key + ' in 1..' + max)
    }
  }
  if ((args.op === 'task') !== (args.goal !== undefined)) throw new Error('Only task requires goal')
  if ((args.op === 'act') !== (args.plan !== undefined)) throw new Error('act requires plan. For task omit plan and use goal.')
  if (args.op === 'act' && parsePlan(args.plan).some(step => step.receipt !== undefined) &&
      (args.until || args.mode === 'drive' || args.screenOnly)) throw new Error('Use per-item receipts and background mode for dialogs')
  if ((args.rounds ?? 1) > 1 && args.op !== 'task') throw new Error('Multiple rounds require a task')
}

export function metrics() {
  return { calls: 0, reads: 0, reused: 0, unchanged: 0, dispatched: 0, rounds: 0,
    firstInputMs: null, observeMs: 0, modelWaitMs: 0, approvalMs: 0, inputMs: 0, totalMs: 0 }
}

export function report(stats) {
  return Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]))
}

async function* planSteps(driver, request, signal, stats) {
  const cancel = new AbortController()
  const combined = AbortSignal.any([signal, cancel.signal])
  let started = now()
  try {
    const chunks = driver.plan(request, combined)
    for await (const step of decode(chunks, combined)) {
      stats.modelWaitMs += now() - started
      yield step
      started = now()
    }
    stats.modelWaitMs += now() - started
  } finally {
    cancel.abort()
  }
}

export async function run(args, driver, signal, stats = metrics()) {
  const start = now()
  const trace = []
  const call = async (method, params = {}) => {
    signal.throwIfAborted()
    stats.calls++
    const result = await driver.call(method, params, signal)
    signal.throwIfAborted()
    return result
  }
  const approve = async detail => {
    const before = now()
    const ok = await driver.approve(detail, signal)
    stats.approvalMs += now() - before
    signal.throwIfAborted()
    if (!ok) throw new Error('Approval denied or unavailable')
  }
  const finish = result => {
    stats.totalMs = now() - start
    return { ...result, trace, metrics: report(stats) }
  }
  validate(args)
  const target = driver.connect ? await driver.connect(args, signal, stats) : await connect(args, call)
  signal.throwIfAborted()
  if (args.op === 'status') return finish({ caps: target.caps, transport: driver.transport })
  if (args.op === 'apps') return finish({ apps: target.apps })
  if (target.windows) return finish({ windows: target.windows, status: args.op === 'windows' ? 'listed' : 'select-window' })
  const { windowId } = target
  const surface = new Surface(call, target, signal, stats, args)
  let lastButton, savedText, dialog, edits
  const completed = []
  const readback = (view, prior) => {
    if (args.table) {
      if (view.secureFocus || view.incomplete) throw new Error('Incomplete or protected table')
      if (args.frame && view.frame !== args.frame) throw new Error('Table changed. Observe the source again.')
      return { frame: view.frame, capturedAt: view.time, table: evaluateTable(parseTable(visibleParagraphs(view)), args.table) }
    }
    const frame = publicFrame(view, args.query, prior)
    if (args.includeMenus) return { includeMenus: true, ...frame }
    if (args.query || view.secureFocus) return frame
    const paragraphs = visibleParagraphs(frame)
    if (!paragraphs) return frame
    const columns = parseTable(paragraphs)?.columns
    return { ...(columns && { columns }), paragraphs, ...(savedText && { saveReadback:
      savedText === paragraphs.join('\n') ? 'unchanged-after-shortcut' : 'changed-after-shortcut' }), ...frame }
  }
  const buttonKey = (frame, name) => createHash('sha256').update(frame).update(name).digest('hex')
  // Saving can change toolbar state while leaving all document paragraphs
  // untouched. Keep only a digest, scoped to the same application and window.
  const saveKey = text => 'save:' + createHash('sha256')
    .update(JSON.stringify([target.appHandle, windowId, text])).digest('hex')
  const result = (status, prior) => {
    const observed = readback(surface.view, prior)
    if (driver.guard && stats.dispatched && !surface.dirty && status !== 'repeat-blocked') {
      driver.guard.key = lastButton ? buttonKey(surface.view.frame, lastButton) : null
      if (observed.saveReadback === 'unchanged-after-shortcut' && args.mode === 'background') {
        driver.guard.key = saveKey(savedText)
      }
    }
    if (!surface.dirty && status !== 'stale' && !args.includeMenus) driver.snapshot?.put(target, surface.view)
    return finish({ status, windowId, ...(completed.length && { completed }), ...observed })
  }
  const timeout = args.timeoutMs ?? (args.op === 'watch' ? 3000 : 800)

  if (args.op === 'watch') {
    const frame = args.frame ?? (args.until ? undefined : (await surface.read()).frame)
    const found = await surface.poll({ until: args.until, frame, timeout })
    return result(found ? 'matched' : 'timeout', frame)
  }
  const mode = args.mode ?? 'preview'
  const live = mode === 'background' || mode === 'drive'
  const instant = args.op === 'task' && shortcut(args.goal)
  const form = args.op === 'task' && !instant && formGoal(args.goal)
  const steps = args.op === 'act' ? parsePlan(args.plan) : instant ? [instant] : form || null
  const planner = args.op === 'task' && !steps
  const maxRounds = args.rounds ?? (planner ? 3 : 1)
  // Authorize the scope first. Capture after any interaction with the approval UI.
  if (args.op === 'task' && !instant && live) {
    await approve({ app: args.app, windowId, mode, goal: args.goal, rounds: maxRounds })
  }
  surface.view = driver.snapshot?.take(target, args, steps)
  if (surface.view) stats.reused++
  const initial = surface.view ?? await surface.read()
  if (args.op === 'observe') return result('observed', args.frame)
  if (args.frame && args.frame !== initial.frame) return result('stale')
  // A value just pasted or filled is not evidence that a later save took place.
  // Intermediate success must be visible outside editable controls.
  const confirmed = view => args.until && containsVisible(view, args.until)
  const submission = Boolean(form) || submits(steps)
  // A planner task may mention a label that is already visible; let the planner
  // confirm the goal instead of treating that label as proof of completion.
  if (args.until && !planner && (submission ? confirmed(initial) : containsVisible(initial, args.until))) return result('matched')
  if (live && steps) {
    for (const step of steps) {
      if (step.changes) preflightReplace(initial, step.changes, step.op === 'replace-document')
    }
  }
  const batch = steps?.some(step => step.receipt !== undefined)
  if (batch) {
    const ids = new Set()
    for (const step of steps) {
      if (step.op === 'menu') {
        if (!hasListItem(initial, step.text)) throw new Error('Need an exact visible row title for each menu')
        const id = resolve(step, initial, target, mode).op.params.elementId
        if (ids.has(id)) throw new Error('Dialog items must resolve to different menu buttons')
        ids.add(id)
      }
      if (step.receipt && hasListItem(initial, step.receipt)) throw new Error('Dialog receipt already visible. Inspect before retrying.')
    }
    if (!live) {
      for (const step of steps) trace.push({ op: step.op, preview: step, deferred: step.op !== 'menu',
        ...(mode === 'guide' && step.op === 'menu' && { marker: resolve(step, initial, target, mode).marker }) })
      return result(mode)
    }
  }
  if (form) {
    for (const step of form) locate(step, initial)
    stats.localForm = 1
  }
  // Opt-in keypad batch: digits, single letters and arithmetic operators are
  // atomic entry keys, not navigation/confirmation buttons. Reuse one complete
  // snapshot for a short sequence of those uniquely resolvable AXPress targets
  // and issue a single fresh read afterwards. Any other button, approval,
  // invalid tree or uncertain resolution falls through to the normal path
  // before any input is sent.
  const atomicKey = /^(?:\p{Nd}|[A-Za-z]|[+\-*/=%.^(),])$/u
  if (args.sameSnapshot && args.op === 'act' && live && steps && steps.length >= 2 && steps.length <= 8 &&
      !initial.incomplete && !initial.secureFocus &&
      steps.every(step => ['find', 'invoke'].includes(step.op))) {
    let actions
    try {
      actions = steps.map(step => {
        const action = resolve(step, initial, target, mode)
        const item = describe(initial.elements.get(action.op.params.elementId))
        return { step, action, item, button: item?.role === 'Button' }
      })
    } catch { actions = undefined }
    const names = actions?.map(entry => entry.item?.name) ?? []
    if (actions && actions.every(entry => entry.action.op.method === 'invoke' && !entry.action.approval) &&
        names.every(name => typeof name === 'string') &&
        actions.every(entry => entry.item?.role === 'Button' && atomicKey.test(entry.item.name))) {
      const batchKey = 'keys:' + createHash('sha256')
        .update(initial.frame).update('\0').update(names.join('\0')).digest('hex')
      if (driver.guard?.batchKey === batchKey ||
          names.some(name => driver.guard?.key === buttonKey(initial.frame, name))) return result('repeat-blocked')
      if (driver.guard) driver.guard.batchKey = batchKey
      for (const { step, action, item, button } of actions) {
        signal.throwIfAborted()
        const sent = now()
        stats.firstInputMs ??= sent - start
        const { method, params } = action.op
        if (driver.guard) driver.guard.key = buttonKey(initial.frame, item.name)
        const response = await call(method, params)
        stats.inputMs += now() - sent
        if (response?.dispatched !== true) throw new Error('Input was not dispatched')
        lastButton = button ? item.name : undefined
        stats.dispatched++
        surface.dirty = true
        trace.push({ op: step.op, ms: Math.round((now() - sent) * 100) / 100 })
      }
      const next = await surface.read()
      if (args.until) {
        if (!(submission ? confirmed(next) : containsVisible(next, args.until)) &&
            !await surface.poll({ until: args.until, timeout, matches: submission ? confirmed : undefined })) {
          return result('unverified')
        }
        return result('matched')
      }
      return result('dispatched')
    }
  }
  const seen = new Set()
  for (let round = 0; round < maxRounds; round++) {
    const original = surface.view
    const before = original.frame
    const used = new Set()
    if (seen.has(before)) return result('no-progress')
    seen.add(before)
    stats.rounds++
    const source = steps ?? planSteps(driver, {
      goal: args.goal, until: args.until, observation: readback(surface.view),
      previous: trace.map(t => t.op),
    }, signal, stats)
    let end, checked = false, acted = false, independent = true
    for await (let step of source) {
      signal.throwIfAborted()
      if (isEnd(step)) { end = step.op; break }
      if (trace.length >= limits.lines) throw new Error('Command budget exhausted')
      if (step.op === 'wait' || step.op === 'expect') {
        if (live && step.op === 'wait') await delay(step.ms, undefined, { signal })
        if (live && step.op === 'expect') {
          if (args.screenOnly) throw new Error('Expect needs accessibility text')
          const recent = !surface.dirty && now() - surface.view.at <= 100
          if (!(recent && satisfies(surface.view, step.text)) &&
              !await surface.poll({ assertion: step.text, timeout })) return result('expectation-failed')
          checked = true
        }
        trace.push({ op: step.op })
        continue
      }
      checked = false
      const named = !!step.name
      if (live && surface.dirty && (named || step.changes || step.op === 'menu' || step.op === 'find' || ['key', 'type', 'paste'].includes(step.op))) {
        await surface.read()
        if (confirmed(surface.view)) return result('matched')
      }
      if (live && acted && step.op === 'find' && !hasFindable(surface.view, step.text)) {
        await surface.poll({ until: step.text, timeout })
      }
      if (live && acted && step.id) {
        if (!independent || mode !== 'background' || used.has(step.id)) return resultAfterRefresh('reobserve')
        const rebound = rebind(step, original, surface.view)
        if (!rebound) {
          if (steps || !args.until) return resultAfterRefresh('reobserve')
          end = 'refresh'
          break
        }
        used.add(step.id)
        step = rebound
      } else if (step.id) used.add(step.id)
      if (batch && step.op === 'menu') {
        if (!hasListItem(surface.view, step.text)) return result('reobserve')
        dialog = { menu: step.text, collected: [] }
        edits = []
      }
      if (batch && step.op === 'find') {
        const command = menuCommand(surface.view, step.text)
        if (!command) throw new Error('Need one exact menu command in a complete tree')
        step = command
      }
      if (batch && step.op === 'fill') edits.push(step)
      const closing = step.receipt !== undefined ? step : undefined
      let edit
      if (step.changes) {
        if (!live) {
          trace.push({ op: step.op, preview: step, approval: true })
          continue
        }
        edit = replaceLines(surface.view, step.changes, step.op === 'replace-document')
        step = { op: 'paste', text: edit.text }
      }
      if (named) {
        if (live && acted && !contains(surface.view.tree, step.name)) {
          await surface.poll({ until: step.name, timeout })
        }
        if (step.op === 'read-field') {
          dialog.collected.push([step.name, readField(surface.view, step.name)])
          trace.push({ op: step.op })
          continue
        }
        if (closing && edits.some(edit => locate(edit, surface.view))) return result('value-mismatch')
        const resolved = locate(step, surface.view)
        if (!resolved) {
          trace.push({ op: step.op, skipped: true })
          continue
        }
        step = resolved
      }
      // A background pointer click may report dispatch even when the app ignores it.
      if (!steps && mode === 'background' && step.op === 'click' && step.id &&
          ['CheckBox', 'Button'].includes(describe(surface.view.elements.get(step.id))?.role)) {
        step = { op: 'invoke', id: step.id }
      }
      if (live && acted && ['click', 'hold', 'drag', 'activate'].includes(step.op)) return resultAfterRefresh('reobserve')
      if (live && now() - surface.view.at > 2500) await surface.verifyUnchanged()
      let action = resolve(step, surface.view, target, mode)
      const item = describe(surface.view.elements.get(action.op.params.elementId))
      if (args.includeMenus && !/^\s*-?\s*\[[\w.:-]+\] AXMenuItem\b/.test(surface.view.elements.get(step.id))) {
        throw new Error('Expected a menu command from the expanded frame')
      }
      if (step.op === 'set' && item && !named && !args.frame && step.text.startsWith(item.name + ' = ')) {
        throw new Error('Field label repeated in the value. Use fill LABEL = VALUE, or set ID VALUE without the label. For a literal assignment supply a verified frame.')
      }
      if (!live) {
        trace.push({ op: step.op, preview: step, approval: action.approval, label: action.label,
          ...(mode === 'guide' && { marker: action.marker }) })
        continue
      }
      const button = item?.role === 'Button' && ['click', 'invoke'].includes(action.op.method)
      if (button && !args.frame && driver.guard?.key === buttonKey(surface.view.frame, item.name)) {
        return result('repeat-blocked')
      }
      const save = action.op.method === 'pressKey' && step.key === 's' &&
        step.mods.length === 1 && step.mods[0] === 'command'
      if (save && mode === 'background' && !stats.dispatched && !args.frame && !args.query &&
          !surface.view.secureFocus && driver.guard?.key?.startsWith('save:')) {
        const paragraphs = visibleParagraphs(surface.view)
        if (paragraphs && driver.guard.key === saveKey(paragraphs.join('\n'))) {
          return { ...result('repeat-blocked'), saveReadback: 'repeat-blocked' }
        }
      }
      if (action.approval || edit) {
        if (surface.dirty) return resultAfterRefresh('reobserve')
        await approve({ app: args.app, windowId, mode, step, label: action.label })
        await surface.verifyUnchanged()
        action = resolve(step, surface.view, target, mode)
      }
      const sent = now()
      stats.firstInputMs ??= sent - start
      const { method, params } = action.op
      const cellClick = method === 'click' && item?.role === 'TextField' &&
        /^[A-Z]{1,3}[1-9]\d{0,6}$/.test(item.name) && grid(surface.view)
      const verify = edit?.verify ?? ((named || !steps || step.op === 'set') &&
        params.elementId && postcondition(step, surface.view, params.elementId))
      independent &&= !edit && !!verify
      const response = await call(method, params)
      stats.inputMs += now() - sent
      if (response?.dispatched !== true) throw new Error('Input was not dispatched')
      if (save && !args.query && !surface.view.secureFocus) {
        savedText = visibleParagraphs(surface.view)?.join('\n')
      } else savedText = undefined
      lastButton = button ? item.name : undefined
      stats.dispatched++
      surface.dirty = true
      acted = true
      trace.push({ op: step.op, ms: Math.round((now() - sent) * 100) / 100 })
      if (cellClick && !satisfies(await surface.read(), 'activeCell=' + item.name)) return result('selection-mismatch')
      if (closing) {
        const matches = view => dialogClosed(view, closing.name, closing.receipt, dialog.menu)
        if (!await surface.poll({ matches, timeout })) return result('unverified')
        completed.push(dialog)
        checked = true
        continue
      }
      // Never wait for a trailing model response or dispatch a queued step after success.
      if (verify || (!steps && args.until)) {
        const next = await surface.read()
        if (verify && !verify(next)) return result('value-mismatch')
        if (confirmed(next)) return result('matched')
      }
    }
    if (!live) return result(mode)
    if (!steps && end === 'refresh' && round + 1 < maxRounds) {
      // A refresh means the planner needs a new tree. Wait briefly for the frame
      // to change, then plan again instead of burning the full receipt timeout.
      if (surface.dirty) await surface.read()
      if (surface.view.frame === before) {
        await surface.poll({ frame: before, timeout: Math.min(timeout, 500) })
      }
      if (surface.view.frame !== before) {
        if (args.until && confirmed(surface.view)) return result('matched')
        continue
      }
      return result('no-progress')
    }
    if (args.until) {
      if (await surface.poll({ until: args.until, timeout, matches: submission ? confirmed : undefined })) return result('matched')
      if (steps || end === 'done') return result('unverified')
    } else {
      return resultAfterRefresh(checked ? 'matched' : stats.dispatched ? 'dispatched' : 'unverified')
    }
  }
  return result('unverified')

  async function resultAfterRefresh(status) {
    if (surface.dirty) await surface.read()
    return result(status)
  }
}

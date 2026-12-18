import { textRisk } from './review.js'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isEnd, limits, parsePlan, shortcut } from './commands.js'
import { connect } from './connection.js'
import { describe, dialogClosed, documentReplaced, hasListItem, locate, menuCommand, postcondition, readField, rebind } from './controls.js'
import { replaceLines, visibleParagraphs } from './paragraphs.js'
import { decode } from './stream.js'
import { formGoal } from './workflow.js'
import { evaluateTable, parseTable, validateTable } from './table.js'
import { contains, grid, publicFrame, resolve, satisfies, Surface } from './surface.js'
import { windowsContains, windowsDocument, windowsMatch, windowsStep } from './windows.js'

const now = () => performance.now()
const modes = ['preview', 'guide', 'background', 'drive']
const operations = ['status', 'apps', 'windows', 'observe', 'watch', 'act', 'task', 'stop', 'history']
const options = ['op', 'app', 'windowId', 'mode', 'plan', 'goal', 'until', 'frame', 'query', 'vision', 'screenOnly', 'rounds', 'timeoutMs', 'reuseMs', 'table', 'includeMenus']
const triggers = new Set(['find', 'invoke', 'click', 'menu', 'save'])
const passive = new Set(['done', 'refresh', 'wait', 'expect', 'show'])

// An edit followed by a submit action (including a trailing done, wait or
// refresh) must be confirmed by text outside editable controls. Planner steps
// are not known up front, so any final receipt for a planner task needs the
// same independent evidence. A lone typed value may still confirm itself.
function submits(steps, windows) {
  if (!steps) return true
  const actions = steps.filter(step => !passive.has(step.op))
  const last = actions.at(-1)
  if (!last) return false
  if (last.op === 'key') {
    if (['return', 'enter'].includes(last.key)) return true
    if ((last.mods?.includes('command') || windows && last.mods?.includes('control')) && last.key === 's') return true
  }
  return (actions.length > 1 || windows) && triggers.has(last.op)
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
    firstInputMs: null, connectMs: 0, observeMs: 0, axMs: 0, axCalls: 0, expandedMs: 0,
    expandedCalls: 0, retryMs: 0, retries: 0, screenshotMs: 0, screenshotCalls: 0,
    autoScreenshots: 0, summarizeMs: 0, modelWaitMs: 0, approvalMs: 0, inputMs: 0, totalMs: 0 }
}

export function report(stats) {
  return Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, v === null ? null : Math.round(v * 100) / 100]))
}

async function* planSteps(driver, request, signal, stats) {
  const cancel = new AbortController()
  const combined = AbortSignal.any([signal, cancel.signal])
  let started = now()
  try {
    const chunks = driver.plan(request, combined)
    for await (const step of decode(chunks, combined, { allowImageRequest: request.allowImageRequest })) {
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
    const result = await driver.call(method, params, signal, stats)
    signal.throwIfAborted()
    return result
  }
  const approve = async detail => {
    const before = now()
    const ok = await driver.approve?.(detail, signal)
    stats.approvalMs += now() - before
    signal.throwIfAborted()
    if (ok !== true) throw new Error('Approval denied or unavailable')
  }
  const finish = result => {
    stats.totalMs = now() - start
    if (result.status === 'preview' || result.status === 'guide') result.stepCount = trace.length
    return { ...result, trace, metrics: report(stats) }
  }
  validate(args)
  const connecting = now()
  const observeBefore = stats.observeMs
  const target = driver.connect ? await driver.connect(args, signal, stats) : await connect(args, call)
  // Initial AX reads can share the connection program. Count that time just once.
  stats.connectMs += Math.max(0, now() - connecting - (stats.observeMs - observeBefore))
  signal.throwIfAborted()
  if (args.op === 'status') return finish({ caps: target.caps, transport: driver.transport })
  if (args.op === 'apps') return finish({ apps: target.apps })
  if (target.windows) return finish({ windows: target.windows, status: args.op === 'windows' ? 'listed' : 'select-window' })
  const { windowId } = target
  const windows = target.caps.platform === 'windows'
  const documentKey = view => windows ? windowsDocument(view) : visibleParagraphs(view)?.join('\n')
  const surface = new Surface(call, target, signal, stats, args)
  const hinted = target.first ? target.expanded : !args.includeMenus &&
    driver.snapshot?.largeWindow?.(target.appHandle) === windowId
  surface.expanded = hinted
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
    if (windows) {
      const current = savedText && windowsDocument(view)
      if (current) frame.saveReadback = savedText === current ? 'unchanged-after-shortcut' : 'changed-after-shortcut'
      return frame
    }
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
    if (surface.expanded && !hinted && !args.includeMenus && !args.screenOnly) driver.snapshot?.rememberSize?.(target)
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
  const plan = args.op === 'act' ? parsePlan(args.plan) : instant ? [instant] : form || null
  // Validate fixed plans before a generated Select All can change the selection.
  const steps = windows && plan ? plan.map(windowsStep) : plan
  const planner = args.op === 'task' && !steps
  // Preserve explicitly scoped AX reads and static actions. Only a planner
  // may add an image, never a filtered query or a frame-bound operation.
  surface.autoVision = planner && args.vision === undefined && !args.screenOnly && !args.query && !args.frame &&
    target.caps?.permissions?.screenRecording !== false && (target.caps?.methods?.includes('screenshot') ?? true)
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
  const confirmed = view => args.until && (windows ? windowsContains(view.tree, args.until, true) :
    view.tree.split('\n').some(row => !/\bAX(?:TextField|TextArea|ComboBox)\b/.test(row) && contains(row, args.until)))
  const submission = Boolean(form) || submits(steps, windows)
  const matched = submission ? confirmed : view => windows ? windowsContains(view.tree, args.until) : contains(view.tree, args.until)
  // A planner task may mention a label that is already visible; let the planner
  // confirm the goal instead of treating that label as proof of completion.
  if (args.until && !planner && matched(initial)) return result('matched')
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
      for (const step of steps) {
        const menu = step.op === 'menu' && resolve(step, initial, target, mode)
        // A later dialog does not exist yet. Recheck its actual controls at dispatch.
        const risk = menu ? menu.risk : textRisk(step.name) ?? textRisk(step.text)
        trace.push({ op: step.op, preview: step, deferred: !menu, ...(risk && { approval: true, risk }),
          ...(mode === 'guide' && menu && { marker: menu.marker }) })
      }
      return result(mode)
    }
  }
  if (form) {
    for (const step of form) locate(step, initial)
    stats.localForm = 1
  }
  const seen = new Set()
  let selectionCheck, waited = false
  for (let round = 0; round < maxRounds; round++) {
    const original = surface.view
    const before = original.frame
    const used = new Set()
    if (seen.has(before)) return result('no-progress')
    seen.add(before)
    stats.rounds++
    const source = steps ?? planSteps(driver, {
      goal: args.goal, until: args.until, observation: readback(surface.view),
      platform: target.caps.platform,
      previous: trace.map(t => t.op),
      allowImageRequest: !!(surface.autoVision && !original.image && !surface.hasSecureField &&
        !trace.length && round === 0 && maxRounds > 1),
    }, signal, stats)
    let end, checked = false, acted = false, independent = true
    for await (let step of source) {
      signal.throwIfAborted()
      if (windows && planner) step = windowsStep(step)
      if (isEnd(step) || step.op === 'request-image') { end = step.op; break }
      if (trace.length >= limits.lines) throw new Error('Command budget exhausted')
      if (step.op === 'wait' || step.op === 'expect') {
        if (live && step.op === 'wait') {
          await delay(step.ms, undefined, { signal })
          waited = true
        }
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
      // A wait or an expectation may separate a Windows selection from typing.
      if (selectionCheck && ['key', 'type', 'paste'].includes(step.op)) {
        if (waited || now() - surface.view.at > 100) await surface.read()
        if (!selectionCheck(surface.view)) return result('selection-mismatch')
      }
      const named = !!step.name
      if (live && surface.dirty && (named || step.changes || step.op === 'menu' || step.op === 'find' || ['key', 'type', 'paste'].includes(step.op))) {
        await surface.read()
        if (confirmed(surface.view)) return result('matched')
      }
      if (live && acted && step.op === 'find') {
        const matches = windows ? view => [...view.elements.values()].some(row => row && windowsMatch(row, step)) :
          view => contains(view.tree, step.text)
        if (!matches(surface.view)) await surface.poll({ matches, timeout })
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
          trace.push({ op: step.op, preview: step, approval: true, risk: 'replacement' })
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
        if (windows && live && acted && step.op === 'fill' && documentReplaced(original, surface.view, step.name)) {
          return result('reobserve')
        }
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
      if (args.includeMenus && !/^\s*-?\s*\[[\w.:/-]+\] AXMenuItem\b/.test(surface.view.elements.get(step.id))) {
        throw new Error('Expected a menu command from the expanded frame')
      }
      if (step.op === 'set' && item && !named && !args.frame && step.text.startsWith(item.name + ' = ')) {
        throw new Error('Field label repeated in the value. Use fill LABEL = VALUE, or set ID VALUE without the label. For a literal assignment supply a verified frame.')
      }
      if (!live) {
        trace.push({ op: step.op, preview: step, approval: action.approval, ...(action.risk && { risk: action.risk }), label: action.label,
          ...(mode === 'guide' && { marker: action.marker }) })
        continue
      }
      const button = item?.role === 'Button' && ['click', 'invoke'].includes(action.op.method)
      if (button && !args.frame && driver.guard?.key === buttonKey(surface.view.frame, item.name)) {
        return result('repeat-blocked')
      }
      const save = action.op.method === 'pressKey' && step.key === 's' &&
        step.mods.length === 1 && step.mods[0] === (windows ? 'control' : 'command')
      if (save && mode === 'background' && !stats.dispatched && !args.frame && !args.query &&
          !surface.view.secureFocus && driver.guard?.key?.startsWith('save:')) {
        const current = documentKey(surface.view)
        if (current !== undefined && driver.guard.key === saveKey(current)) {
          return { ...result('repeat-blocked'), saveReadback: 'repeat-blocked' }
        }
      }
      if (action.approval || edit) {
        if (surface.dirty) return resultAfterRefresh('reobserve')
        await approve({ app: args.app, windowId, mode, step, label: action.label, risk: edit ? 'replacement' : action.risk })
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
      let response, observation
      if (windows && mode === 'background' && method === 'setValue' && verify &&
          !args.vision && !args.screenOnly && driver.setAndRead) {
        signal.throwIfAborted()
        stats.calls++
        const pair = await driver.setAndRead(params, surface.readParams, signal)
        signal.throwIfAborted()
        response = pair.response
        observation = pair.observation
        if (observation) {
          stats.calls++
          stats.observeMs += observation.ms
          stats.axToolMs = (stats.axToolMs ?? 0) + observation.ms
        }
      } else {
        response = await call(method, params)
      }
      const inputMs = Math.max(0, now() - sent - (observation?.ms ?? 0))
      stats.inputMs += inputMs
      if (response?.dispatched !== true) throw new Error('Input was not dispatched')
      if (save && !args.query && !surface.view.secureFocus) {
        savedText = documentKey(surface.view)
      } else savedText = undefined
      lastButton = button ? item.name : undefined
      stats.dispatched++
      surface.dirty = true
      acted = true
      trace.push({ op: step.op, ms: Math.round(inputMs * 100) / 100 })
      // UIA can itself focus the target on a background setValue. Continue
      // with a scoped readback, but never chain desktop input across focus.
      if (windows && params.useSystemInput && response.foregroundChanged === true) return resultAfterRefresh('reobserve')
      selectionCheck = action.verifySelection
      waited = false
      const selection = selectionCheck && await surface.read()
      if (selection && !selectionCheck(selection)) return result('selection-mismatch')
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
        const next = selection || await surface.read(false, observation)
        if (verify && !verify(next)) return result('value-mismatch')
        if (confirmed(next)) return result('matched')
      }
    }
    if (end === 'request-image') {
      await surface.read(true)
      continue
    }
    if (!live) {
      const preview = result(mode)
      if (planner) {
        preview.stopReason = end ?? 'stream-end'
        if (!preview.stepCount) {
          // Program users receive the raw value without the host output renderer.
          preview.guidance = 'No steps planned. No input was sent. Planner stopped at ' + preview.stopReason +
            '. Report zero planned steps. Keep the preview read-only. Do not claim completion, inspect source or retry in background.'
        }
      }
      return preview
    }
    if (!steps && end === 'refresh' && round + 1 < maxRounds) {
      // A refresh means the planner needs a new tree. Wait briefly for the frame
      // to change, then plan again instead of burning the full receipt timeout.
      if (surface.dirty) await surface.read()
      if (surface.view.frame === before) {
        await surface.poll({ frame: before, timeout: Math.min(timeout, 500) })
      }
      if (surface.view.frame !== before) {
        if (args.until && confirmed(surface.view)) return result('matched')
        if (selectionCheck) waited = true
        continue
      }
      return result('no-progress')
    }
    if (args.until) {
      if (windows && !surface.dirty && matched(surface.view)) return result('matched')
      if (await surface.poll({ timeout, matches: matched })) return result('matched')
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

import { randomUUID } from 'node:crypto'
import { decode } from './stream.js'
import { planner } from './dsh.js'
import { limits } from './commands.js'

// The host owns the model. Only validated command lines travel back to the
// program. Neither this binding nor the planner has a desktop dispatch path.
function parse(args) {
  if (typeof args.plan !== 'string' || args.plan.length > 98304 ||
      Object.keys(args).some(key => !['op', 'plan'].includes(key))) throw Error('Invalid planner request')
  let data
  try { data = JSON.parse(args.plan) } catch { throw Error('Invalid planner request') }
  const { goal, until, observation, previous, screenshotId } = data ?? {}
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 2048 ||
      (until !== undefined && (typeof until !== 'string' || until.length > 2048)) ||
      typeof observation?.tree !== 'string' || observation.tree.length > 12000 ||
      typeof observation.frame !== 'string' || !/^[0-9a-f]{24}$/.test(observation.frame) ||
      (screenshotId !== undefined && (typeof screenshotId !== 'string' || !screenshotId || screenshotId.length > 512)) ||
      'image' in observation || !Array.isArray(previous) || previous.length > limits.lines ||
      !previous.every(op => typeof op === 'string' && /^[a-z-]{1,32}$/.test(op))) {
    throw Error('Expected a bounded accessibility observation')
  }
  return { goal, until, observation, previous, screenshotId, allowImageRequest: data.allowImageRequest === true,
    platform: data.platform === 'windows' ? 'windows' : 'macos' }
}

export function programPlanner(ctx, route) {
  const streams = new Map()
  // Never accept file paths, arbitrary attachment IDs or unfiltered tool output.
  // A program may consume its own latest, policy-approved screenshot once.
  const screenshots = new WeakMap()
  ctx.on('tools/result', (exec, result) => {
    if (exec.name !== 'cua' || exec.arguments?.method !== 'screenshot' ||
        !exec.parent?.token || !exec.agent || exec.host) return
    screenshots.delete(exec.agent)
    if (result.isError || exec.signal.aborted) return
    const images = result.content.filter(block => block.type === 'image')
    if (images.length === 1 && images[0].attachment?.attachmentId) {
      screenshots.set(exec.agent, { parent: exec.parent.token, block: images[0] })
    }
  })
  function close(state) {
    if (streams.get(state.agent) !== state) return
    streams.delete(state.agent)
    clearTimeout(state.timer)
    state.controller.abort()
    state.lines.return().catch(() => {})
  }
  // The parent token is minted by DSH. Never resume an iterator in a later
  // run_code call, even if the worker and the Agent survived the previous run.
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'run_code') return next()
    try { return await next() } finally {
      if (screenshots.get(exec.agent)?.parent === exec.token) screenshots.delete(exec.agent)
      const state = streams.get(exec.agent)
      if (state && state.parent === exec.token) close(state)
    }
  })
  ctx.effect(() => () => { for (const state of streams.values()) close(state) }, 'cua-flow.planners')
  return async (args, exec) => {
    const { agent, parent, signal } = exec
    if (!parent?.token || !ctx.tools.get('run_code', agent)) throw Error('Only available inside a DSH program')
    signal.throwIfAborted()
    let state = streams.get(agent)
    if (args.frame) {
      if (!state || state.parent !== parent.token || args.frame !== state.id ||
          Object.keys(args).some(k => !['op', 'frame', 'plan'].includes(k))) throw Error('Expired planner stream')
      if (args.plan === 'close') {
        close(state)
        return { status: 'closed' }
      }
      if (args.plan !== undefined || state.reading) throw Error('Invalid planner pull')
    } else {
      if (state) throw Error('Another planner stream is running')
      const { screenshotId, ...request } = parse(args)
      if (screenshotId !== undefined) {
        const shot = screenshots.get(agent)
        if (!shot || shot.parent !== parent.token || shot.block.attachment.attachmentId !== screenshotId) {
          throw Error('No matching DSH screenshot in this program')
        }
        screenshots.delete(agent)
        request.observation.image = shot.block
      }
      const controller = new AbortController()
      const chunks = planner(ctx, agent, route)(request, controller.signal)
      state = { agent, parent: parent.token, id: randomUUID(), controller,
        lines: decode(chunks, controller.signal, { lines: true, allowImageRequest: request.allowImageRequest }) }
      streams.set(agent, state)
      state.timer = setTimeout(() => close(state), 120000)
      state.timer.unref()
    }
    const cancel = () => close(state)
    signal.addEventListener('abort', cancel, { once: true })
    state.reading = true
    try {
      const { value, done } = await state.lines.next()
      signal.throwIfAborted()
      state.controller.signal.throwIfAborted()
      const last = done || /^(?:done|refresh|request-image)$/.test(value.trim())
      if (last) close(state)
      return { status: 'ptc-plan', ...(done ? {} : { line: value }), ...(!last && { cursor: state.id }) }
    } catch (error) {
      close(state)
      signal.throwIfAborted()
      // A decoder error can contain an entire model line. Report only its class.
      const message = error?.message ?? ''
      const reason = /\(line \d+:|Invalid command|Command budget|Command too long|Plan too long|Planner may only emit/.test(message)
        ? 'invalid-command' : /Empty plan/.test(message) ? 'empty-output'
          : /Planner stopped|Planner disconnected|Model revised/.test(message) ? 'incomplete-stream'
            : /UNSUPPORTED_CONTENT|image input|vision model/i.test(message) ? 'unsupported-image' : 'model-error'
      throw Error('DSH planning failed (' + reason + '). No further commands will be issued.')
    } finally {
      state.reading = false
      signal.removeEventListener('abort', cancel)
    }
  }
}

const now = () => performance.now()
const debug = process.env.FLOW_DEBUG === '1'

// Only record enum-like choices. Do not put goals, typed values or selectors in a report.
function recordFlow(row, args) {
  let value = args
  if (typeof args === 'string') {
    try { value = JSON.parse(args) } catch { value = null }
  }
  const op = typeof value?.op === 'string' && /^[a-z_]{1,32}$/.test(value.op) ? value.op : 'invalid'
  row.ops.push(op)
  if (op === 'observe' && value.table) (row.workflows ??= []).push('table')
  if (op === 'apply' && Array.isArray(value.items)) (row.workflows ??= []).push(value.read ? 'inspectItems' : 'editItems')
  if (['act', 'task', 'apply'].includes(op)) {
    const mode = value.mode === undefined ? 'omitted' :
      ['preview', 'guide', 'background', 'drive'].includes(value.mode) ? value.mode : 'invalid'
    row.actionModes ??= []
    row.actionModes.push(mode)
  }
}

export function measure(ctx, getCurrent, inputs, limits = { models: 14, tools: 8 }) {
  ctx.on('cua/operation-submit', e => {
    const current = getCurrent()
    if (!current || e.sessionId !== current.agent.id) return
    const { row, start } = current
    if (inputs.has(e.method)) {
      const elapsed = Math.round(now() - start)
      row.firstMs ??= elapsed
      row.interaction?.inputMs.push(elapsed)
      row.inputs.push(e.method)
    } else if (e.method === 'getState') row.reads++
    else if (e.method === 'screenshot') row.screenshots = (row.screenshots ?? 0) + 1
  })
  ctx.on('llm/stream', (options, next) => {
    const current = getCurrent()
    const source = next()
    if (!current || current.agent.session.id !== options.sessionId) return source
    const { row, agent } = current
    row.models++
    if (options.system?.startsWith('Operate only')) row.plans++
    if (row.models > limits.models) agent.cancel({ kind: 'hook', reason: 'model limit' })
    return (async function* () {
      for await (const chunk of source) {
        if (chunk.type === 'usage') {
          row.usage ??= { calls: 0 }
          row.usage.calls++
          for (const [k, v] of Object.entries(chunk.usage ?? {})) if (typeof v === 'number') row.usage[k] = (row.usage[k] ?? 0) + v
        }
        yield chunk
      }
    })()
  })
  ctx.on('session/event', (session, e) => {
    const current = getCurrent()
    if (!current || session !== current.agent.session) return
    const { row, agent } = current
    if (e.type === 'tool/call') {
      row.tools.push(e.data.name)
      row.ops ??= []
      if (e.data.name === 'cua_flow') recordFlow(row, e.data.arguments)
      if (row.tools.length > limits.tools) agent.cancel({ kind: 'hook', reason: 'tool limit' })
      if (debug) console.log('tool', e.data.name, e.data.arguments.slice(0, 650))
    }
    if (e.type === 'tool/result') {
      const m = e.data.message
      const text = m.content.filter(c => c.type === 'text').map(c => c.text).join(' ')
      if (!m.isError && row.inputs.length && text.includes(current.receipt)) row.verified = true
      if (m.isError) {
        row.errors.push(e.data.error?.code ?? 'TOOL_ERROR')
        if (e.data.error?.code === 'SESSION_LOCKED' || /An unlocked desktop is required|\bSESSION_LOCKED\b/.test(text)) {
          row.interruption = 'locked'
        }
      }
      if (debug) console.log('result', text.slice(0, 950))
    }
    if (e.type === 'assistant/message') {
      const text = e.data.message.content.filter(c => c.type === 'text').map(c => c.text).join(' ')
      if (text) row.claimed = /^DONE[.。!]?$/i.test(text.trim())
    }
    if (e.type === 'turn/end') {
      row.end = e.data.reason.kind
      if (e.data.reason.error) row.errors.push(e.data.reason.error.code)
    }
  })
}

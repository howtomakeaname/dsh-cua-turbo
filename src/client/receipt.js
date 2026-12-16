// This policy belongs to a private worker for one running client. No
// persistent DSH grants or macOS privacy settings are changed.
export function localConsent(job, request, standalone) {
  const [q] = request.questions
  if (!job.agent || job.agent !== request.agent || job.ask || request.questions.length !== 1 ||
      q.intent?.kind !== 'approval' || !(q.id === 'cua-app-access' || q.id?.startsWith('cua-flow-'))) {
    throw new Error('Unexpected question')
  }
  if (job.stopped || !['task', 'window'].includes(job.kind)) return 'deny'
  return standalone ? 'allow' : 'ask'
}

// A tool request, a transport acknowledgement and a successful application
// check are different events. Only native receipts contribute input counts.
export function evidence() {
  const summary = { calls: 0, inputs: 0, reads: 0, failures: 0, status: 'no-call' }
  function add(value, error = false) {
    summary.calls++
    const m = value?.metrics
    if (Number.isSafeInteger(m?.dispatched) && m.dispatched > 0) summary.inputs += m.dispatched
    if (Number.isSafeInteger(m?.reads) && m.reads > 0) summary.reads += m.reads
    if (error || !value?.status) {
      summary.failures++
      summary.status = 'failed'
    } else summary.status = value.status
  }
  return { add, summary }
}

export function outcome(summary) {
  if (summary.stopped) return 'unverified'
  if (summary.verified === false) return 'unverified'
  if (!summary.calls) return 'no-call'
  if (summary.status === 'select-window') return 'select-window'
  if (summary.failures || !['matched', 'observed', 'dispatched', 'listed'].includes(summary.status)) return 'unverified'
  if (summary.verified === true && summary.reads && summary.status === 'matched') return 'matched'
  if (!summary.inputs) return summary.reads ? 'observed' : 'no-input'
  return summary.status === 'matched' && summary.calls === 1 ? 'matched' : 'dispatched'
}

// All offsets share the same worker clock, so they overlap. A transport
// acknowledgement does not establish that the intended field changed.
export function timeline(timing, inputs) {
  if (!timing) return ''
  const stages = [['planMs', '规划'], ['firstToolMs', '调工具'], ['firstAppMs', '定位'], ['firstReadMs', '读窗口'],
    ['firstAckMs', '首个输入回执'], ['totalMs', '总计']]
  const parts = stages.filter(([key]) => Number.isFinite(timing[key]) && (key !== 'firstAckMs' || inputs > 0))
    .map(([key, label]) => label + ' ' + (timing[key] / 1000).toFixed(2) + 's')
  return parts.length ? '从 DSH 接收任务起 · ' + parts.join(' · ') : ''
}

// Allow longer runs after real progress. Repeated observations alone never
// extend the budget. A limit or deadline must preserve earlier receipts.
export function withinBudget(calls, summary) {
  return calls <= (summary.inputs > 0 ? 24 : 12)
}

// DSH does not forward a result value on a failed call. Only parse the
// terminal counter appended by our own tool, never model or window text.
export function failedReceipt(error) {
  const count = /\((\d{1,2}) acknowledged inputs\. Inspect before retrying\.\)$/.exec(error?.message)
  return { status: 'failed', metrics: { dispatched: Number(count?.[1] ?? 0) } }
}

// The native chooser accepts only an index into our current candidate list.
// Never guess the largest window or pass a model-selected ID to the driver.
export async function windowTask({ app, goal }, execute, ask, signal) {
  const args = { op: 'task', app, goal, mode: 'background' }
  const first = await execute(args)
  signal.throwIfAborted()
  if (first?.status !== 'select-window' || first.metrics?.dispatched !== 0 || !Array.isArray(first.windows)) return first
  const candidates = first.windows.filter(w => w.isOnScreen && w.onCurrentSpace !== false && w.windowId)
  const windowId = await chooseWindow(candidates, ask, async () => (await execute({ op: 'windows', app })).windows, signal)
  if (!windowId) return first
  return execute({ ...args, windowId })
}

export async function chooseWindow(candidates, ask, refresh, signal) {
  if (!candidates.length || candidates.length > 40) return
  const labels = candidates.map(w => {
    const title = String(w.title || '未命名窗口').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 90)
    return title + '  ·  ' + (w.bounds ? Math.round(w.bounds.width) + ' × ' + Math.round(w.bounds.height) + '  ·  ' : '') + '#' + w.windowId
  })
  const selected = await ask('选择要操作的窗口。仅本次任务有效。', labels)
  signal.throwIfAborted()
  if (!Number.isInteger(selected) || !candidates[selected]) return
  const { windowId, title } = candidates[selected]
  const fresh = await refresh()
  signal.throwIfAborted()
  if (!fresh?.some(w => w.windowId === windowId && w.title === title &&
      w.isOnScreen && w.onCurrentSpace !== false)) return
  return windowId
}

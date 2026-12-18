import { randomUUID } from 'node:crypto'

const reasons = {
  destructive: '这一步可能删除或覆盖数据',
  sensitive: '这一步可能发送内容、付款或更改权限',
  confirmation: '这一步可能确认操作或提交内容',
  'unknown-target': '无法确认目标控件的用途',
  'system-input': '这一步会激活应用或使用系统键鼠',
  shortcut: '快捷键可能更改当前内容',
  clipboard: '粘贴会覆盖 Windows 剪贴板中的内容',
  multiline: '粘贴内容可能触发多项输入',
  replacement: '这一步会替换选中的文档内容',
}

const approve = 'Allow once', reject = 'Deny'
const options = () => [{ label: reject }, { label: approve }]
const clean = s => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')

function accepted(reply, id) {
  const rows = reply?.answers
  if (!Array.isArray(rows) || rows.length !== 1) return false
  const [row] = rows
  return row?.id === id && (row.custom === undefined || row.custom === '') &&
    Array.isArray(row.selected) && row.selected.length === 1 && row.selected[0] === approve
}

// Do not put editable AX values, typed text or the clipboard in the prompt
// or the program tool log. Keep the key chord or point and the resolved control.
function review({ app, windowId, mode, goal, rounds, step, label, risk }) {
  const scope = { app: clean(app), windowId: clean(windowId), mode }
  if (goal) return { ...scope, goal, rounds }
  const { op, id, key, mods, x, y, kind, from, to, ms } = step
  const target = label?.split(/ actions=| = "/, 1)[0]?.trim().slice(0, 240)
  return { ...scope, risk, step: { op, id, key, mods, x, y, kind, from, to, ms },
    ...(target && { label: clean(target) }) }
}

const verbs = {
  click: '点击', hold: '长按', move: '移动指针', invoke: '操作', find: '操作', menu: '打开菜单',
  activate: '激活应用', set: '改写', type: '输入文字', paste: '粘贴', select: '选择文字',
}

function question(detail) {
  const { risk, step, label, app, windowId } = detail
  if (!step) return '允许在此窗口规划并执行任务？风险操作仍需逐步确认。'
  const verb = step.kind === 'right' ? '右键点击' : step.kind === 'double' ? '双击' : verbs[step.op] ?? step.op
  const name = /"(?:[^"\\]|\\.)*"/.exec(label)?.[0] ?? label
  const action = step.key ? '按下 ' + [...step.mods, step.key].join('+') :
    step.from ? '拖动 (' + step.from.x + ', ' + step.from.y + ') → (' + step.to.x + ', ' + step.to.y + ')' :
    step.x !== undefined ? verb + ' (' + step.x + ', ' + step.y + ') · 窗口千分比' :
      verb + (name ? ' ' + name : '')
  return reasons[risk] + '。仅允许这一次？\n' + app + ' · 窗口 ' + windowId + '\n' + action
}

async function askHost(ctx, agent, detail, signal) {
  signal.throwIfAborted()
  const id = 'cua-flow-' + (detail.step ? 'action-' : 'goal-') + randomUUID()
  try {
    const reply = await ctx.get('userQuestions')?.ask({ agent, signal, questions: [{
      id, question: question(detail), detail: JSON.stringify(detail), options: options(),
      intent: { kind: 'approval', approve, reject, subject: { name: detail.app } },
    }] })
    signal.throwIfAborted()
    return accepted(reply, id)
  } catch {
    signal.throwIfAborted()
    return false
  }
}

export function ask(ctx, agent, detail, signal) {
  return askHost(ctx, agent, review(detail), signal)
}

// Program tools can ask ordinary questions, but only a blocking host approval
// has the one-shot approval intent. Never fall back to a chat answer for input.
export async function askInProgram(tools, detail, signal) {
  const data = review(detail)
  const id = randomUUID()
  signal.throwIfAborted()
  try {
    if (typeof tools.cua_flow === 'function') {
      const result = await tools.cua_flow({ op: 'ptc_review', frame: id, plan: JSON.stringify(data) })
      signal.throwIfAborted()
      return result?.status === 'ptc-approved' && result.frame === id
    }
    // A standalone custom planner can request its task scope without a host.
    if (data.step || !tools.ask_user_question) return false
    const reply = await tools.ask_user_question({ questions: [{
      id, question: question(data) + ' ' + JSON.stringify(data), options: options(),
    }] })
    signal.throwIfAborted()
    return accepted(reply, id)
  } catch {
    signal.throwIfAborted()
    return false
  }
}

export async function programReview(ctx, exec, args, boundary) {
  if (!exec.parent?.token || !ctx.tools.get('run_code', exec.agent)) throw Error('Only available inside a DSH program')
  const invalid = () => { throw Error('Invalid program approval request') }
  if (Object.keys(args).some(k => !['op', 'frame', 'plan'].includes(k)) ||
      typeof args.frame !== 'string' || !/^[a-f0-9-]{36}$/.test(args.frame) ||
      typeof args.plan !== 'string' || args.plan.length > 16384) invalid()
  let detail
  try { detail = JSON.parse(args.plan) } catch { invalid() }
  const valid = value => typeof value === 'string' && value.trim() && value.length <= 2048
  if (!valid(detail?.app) || !valid(detail.windowId) || !['background', 'drive'].includes(detail.mode) ||
      (detail.step ? !Object.hasOwn(reasons, detail.risk) || !valid(detail.step.op) || detail.goal !== undefined ||
        (detail.label !== undefined && !valid(detail.label)) ||
        (detail.step.key !== undefined && (!valid(detail.step.key) || !Array.isArray(detail.step.mods) ||
          !detail.step.mods.every(valid)))
        : !valid(detail.goal))) invalid()
  // The worker supplies no authorization decision. Create a fresh question
  // on the current agent, even when the same request is submitted twice.
  if (!await ask(ctx, exec.agent, detail, exec.signal)) return boundary.block(exec, 'ACCESS_DENIED', { dispatched: 0 })
  return { status: 'ptc-approved', frame: args.frame }
}

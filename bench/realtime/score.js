// Join the client clock to the fixture's independent input log. Export only
// relative times and known event labels, never a transcript or window image.
const protocol = new Set(['audio-start', 'audio-end', 'correction-start', 'correction-end',
  'response.canceled', 'response.function_call_arguments.done', 'matched', 'interrupted'])
const controls = /^(input|state)=(打开目录|目录已打开|查询|正在加载|数据已就绪|下一步|核对完成|开始准备|正在准备|蓝色可用|蓝色|绿色|已选蓝色|已选绿色)$/

export function evidence(trial, log) {
  if (trial.source !== 'seed-online' || !(trial.frames > 0)) throw new Error('Expected a live test')
  const events = trial.events.filter(([, label]) => protocol.has(label))
  const start = events.find(([, label]) => label === 'audio-start')?.[0]
  const end = trial.events.find(([, label]) => label === 'trial-end')?.[0] ?? Infinity
  const rows = log.trim().split('\n').map(line => {
    const [at, label] = line.split(' ')
    return [Number(at), label]
  })
  const reset = rows.findLastIndex(([at, label]) => at < start && label === 'input=重置')
  if (reset < 0 || start - rows[reset][0] > 20000) throw new Error('Missing matching reset')
  const clicks = []
  for (const [at, label] of rows.slice(reset + 1)) {
    if (at > end || label === 'input=重置') break
    if (label === 'state=请选择操作') continue
    if (!controls.test(label)) throw new Error('Unexpected fixture event')
    clicks.push([at, label])
  }
  const relative = rows => rows.map(([at, label]) => [at - start, label])
  return { name: trial.name, frames: trial.frames, events: relative(events), fixture: relative(clicks) }
}

export function score({ name, events, fixture }) {
  const time = label => events.find(([, event]) => event === label)?.[0]
  const at = label => fixture.find(([, event]) => event === label)?.[0]
  const inputs = fixture.filter(([, label]) => label.startsWith('input='))
  const exact = (...buttons) => inputs.length === buttons.length &&
    inputs.every(([ms, label], i) => ms >= 0 && label === 'input=' + buttons[i])
  const diff = (a, b) => Number.isFinite(a - b) ? a - b : null
  const end = time('audio-end')
  if (time('audio-start') !== 0 || !(end > 0)) throw new Error('Incomplete utterance')
  const firstMs = inputs[0]?.[0] ?? null
  const result = { name, firstMs, afterSpeechMs: firstMs == null ? null : firstMs - end }
  const one = time('correction-start') === undefined
  if (name === 'early') {
    const opened = one && exact('打开目录') && at('state=目录已打开') >= firstMs
    return { ...result, opened, success: opened && firstMs < end }
  }
  if (name === 'silent') {
    const ready = at('state=数据已就绪'), next = at('input=下一步')
    return { ...result, afterReadyMs: diff(next, ready), success: one && exact('查询', '下一步') &&
      ready > firstMs && next >= ready && at('state=核对完成') >= next }
  }
  if (name !== 'blue') throw new Error('Unknown test')
  const change = time('correction-start'), final = time('correction-end'), green = at('input=绿色')
  const cancel = events.find(([ms, label]) => ms >= change && label === 'response.canceled')?.[0]
  return { ...result, cancelMs: diff(cancel, change), afterCorrectionMs: diff(green, final),
    oldClicks: inputs.filter(([, label]) => label === 'input=蓝色').length,
    success: exact('开始准备', '绿色') && change > firstMs && final > change &&
      green >= final && at('state=已选绿色') >= green }
}

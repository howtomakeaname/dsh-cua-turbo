// Import from a Desktop cua_run_code session. Only this disposable window
// is accepted. No microphone, transcript files or personal app windows.
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { metrics } from '../../src/run.js'
import { conversation } from '../../src/realtime/session.js'
import { windowDriver } from '../../src/realtime/window.js'
import { labImage } from './attachment.js'

export const app = fileURLToPath(new URL('../../.local/seed-realtime-lab/RealtimeBench.app', import.meta.url))

export async function prepare(cua, signal, retained) {
  const { appHandle } = retained ?? await cua({ method: 'getApp', params: { selector: app } })
  const windows = await cua({ method: 'listWindows', params: { appHandle } })
  const matches = windows.filter(w => w.isOnScreen && w.title === 'SkyDive Realtime Lab' && w.appName === 'RealtimeBench')
  if (matches.length !== 1) throw new Error('Expected one RealtimeBench window')
  const target = { app, windowId: matches[0].windowId, mode: 'background' }
  const driver = windowDriver({
    call: (method, params) => cua({ method, params }),
    connect: async () => ({ appHandle, windows }),
    approve: async () => false,
  }, labImage)
  await driver.selectWindow(target, signal, metrics())
  return { target, driver }
}

export async function replay(cua) {
  const signal = AbortSignal.timeout(25000)
  const { driver, target } = await prepare(cua, signal)
  const shot = await driver.capture(target, signal)
  const stats = metrics(), trace = [], start = Date.now()
  let failure, revision = '1'
  const record = event => trace.push([Date.now() - start, event])
  const loop = conversation({ driver, target, signal, stats, notify() {}, fail(e) { failure = e },
    send(e) {
      if (e.type === 'session.update') revision = e.session.tools[0].name.split('_').at(-1)
      if (e.items) record(e.items.map(i => JSON.parse(i.content[0].text).status).join(','))
    },
  })
  const event = (type, extra) => loop.receive({ type, ...extra })
  const speech = (commit = true) => {
    event('conversation.item.input_audio_transcription.started')
    if (commit) event('input_audio_buffer.committed')
  }
  let id = 0
  function call(...items) {
    event('response.function_call_arguments.done', { items: items.map(([name, args]) =>
      ({ name, call_id: 'replay-' + ++id, arguments: JSON.stringify(args) })) })
    return loop.settle()
  }
  const button = (title, epoch = revision) => ['apply_' + epoch, { button: title }]
  const wait = until => ['wait_' + revision, { until }]
  const matches = async until => {
    const r = await driver.execute({ ...target, op: 'observe' }, signal, metrics())
    return r.tree.includes(until)
  }
  speech()
  await call(button('重置'))
  record('utterance-start')
  speech(false)
  await call(button('打开目录'))
  const early = await matches('目录已打开')
  record('simulated-audio-end')
  event('input_audio_buffer.committed')
  speech()
  await call(button('查询'), wait('数据已就绪'), button('下一步'))
  const silent = await matches('核对完成')
  speech()
  await call(button('开始准备'))
  const stale = button('蓝色')
  const old = call(wait('蓝色可用'), stale)
  await delay(400)
  record('cancel')
  event('response.canceled')
  await old
  speech()
  await call(stale)
  await call(button('绿色'))
  const corrected = await matches('已选绿色')
  if (failure) throw failure
  return { source: 'scripted-events', windowId: target.windowId, captured: shot.data.length > 0,
    start, trace, early, silent, corrected, inputs: stats.dispatched }
}

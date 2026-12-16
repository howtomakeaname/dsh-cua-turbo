import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createDriver } from '../../src/dsh.js'
import { windowDriver } from '../../src/realtime/window.js'
import { conversation } from '../../src/realtime/session.js'
import { metrics } from '../../src/run.js'

// Optional extension of the isolated FlowBench test. Uses the real DSH driver
// and generated response events, without a Seed account or microphone.
export async function smoke(ctx, agent, target, count, screenshot) {
  const signal = AbortSignal.timeout(18000)
  const base = createDriver(ctx, { agent, deferContext() {} })
  const driver = windowDriver(base, (ref, signal) => ctx.get('attachments').readImage(ref, signal))
  const stats = metrics()
  await base.connect({ op: 'windows', app: target.app }, signal, stats)
  await driver.selectWindow(target, signal, stats)
  if (screenshot) assert.ok((await driver.capture(target, signal)).data.length)
  let failure, revision = '1', id = 0
  const loop = conversation({ target, driver, signal, stats, notify() {}, fail(error) { failure = error },
    send(event) {
      if (event.type === 'session.update') revision = event.session.tools[0].name.split('_').at(-1)
    },
  })
  const speech = () => loop.receive({ type: 'conversation.item.input_audio_transcription.started' })
  const commit = () => loop.receive({ type: 'input_audio_buffer.committed' })
  const call = (tool, data, turn = revision) => ({
    name: tool + '_' + turn, call_id: 'local-' + ++id, arguments: JSON.stringify(data),
  })
  const receive = async (...items) => {
    loop.receive({ type: 'response.function_call_arguments.done', items })
    await loop.settle()
    if (failure) throw failure
  }
  speech()
  await receive(call('inspect', {}))
  assert.equal(loop.turns[0].status, 'observed')
  commit()
  await receive(call('apply', { button: 'Increment', until: 'Count ' + (count + 1) }))
  assert.equal(loop.turns.at(-1).status, 'matched')
  const late = call('apply', { button: 'Increment' })
  const waiting = receive(call('wait', { until: 'not visible' }), call('apply', { button: 'Increment' }))
  await delay(150)
  loop.receive({ type: 'response.canceled' })
  await waiting
  speech()
  commit()
  await receive(late)
  const final = await driver.execute({ ...target, op: 'observe' }, signal, metrics())
  assert.ok(final.tree.includes('Count ' + (count + 1)))
  assert.equal(stats.dispatched, 1)
  console.log('REALTIME_SMOKE', JSON.stringify({ transport: base.transport, screenshot, inputs: stats.dispatched,
    events: 'scripted', turns: loop.turns.map(t => t.status) }))
}

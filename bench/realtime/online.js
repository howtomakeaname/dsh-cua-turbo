// Run inside the existing Desktop session. Replaces the microphone with paced
// local PCM, keeps the production WebSocket and the real CUA window driver.
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { app, prepare } from './desktop.js'
import { apiKey, connectSeed } from '../../src/realtime/seed.js'
import { conversation } from '../../src/realtime/session.js'
import { metrics } from '../../src/run.js'

const audio = new URL('../../.local/seed-realtime-lab/audio/', import.meta.url)
const execute = promisify(execFile)
const times = { early: 8, silent: 13, blue: 19 }

// Retain one authorization across trials. Resolve the current program binding
// on each use because a Desktop REPL can keep variables between tool calls.
export async function desktop(getTools) {
  const held = await getTools().cua({ method: 'getApp', params: { selector: app } })
  if (held.bundleId !== 'local.dsh.realtime.bench') throw new Error('Wrong test application')
  return name => online(q => getTools().cua(q), name, (cua, signal) => prepare(cua, signal, held))
}

async function jpeg(data) {
  if (data[0] === 255 && data[1] === 216 && data.length < 650000) return data.toString('base64')
  const dir = await mkdtemp(join(tmpdir(), 'skydive-bench-'))
  try {
    const raw = join(dir, 'window'), out = join(dir, 'image.jpg')
    await writeFile(raw, data)
    await execute('/usr/bin/sips', ['-Z', '1280', '-s', 'format', 'jpeg', '-s', 'formatOptions', '75', raw, '--out', out])
    return (await readFile(out)).toString('base64')
  } finally { await rm(dir, { force: true, recursive: true }) }
}

export async function online(cua, trial, fixture = prepare) {
  const shortcut = trial === 'early-local'
  const name = shortcut ? 'early' : trial
  if (!Object.hasOwn(times, name)) throw new Error('Expected early, early-local, silent or blue')
  const source = await readFile(new URL(name + '.pcm', audio))
  const correction = await readFile(new URL('correct.pcm', audio))
  if (source.length < 32000 || correction.length < 32000) throw new Error('Missing synthetic audio')
  const local = new AbortController()
  const signal = AbortSignal.any([local.signal, AbortSignal.timeout(50000)])
  const { target, driver } = await fixture(cua, signal)
  const key = await apiKey()
  const reset = await driver.execute({ ...target, op: 'act', plan: 'submit 重置' }, signal, metrics())
  if (!reset.tree?.includes('请选择操作')) throw new Error('Reset failed')
  const stats = metrics(), events = []
  let socket, ready = false, frames = 0, firstInput, corrected, picture
  const mark = label => events.push([Date.now(), label])
  const live = conversation({ target, driver, signal, stats,
    earlyButton: shortcut ? '打开目录' : undefined, notify() {},
    send(e) {
      if (e.items) mark(e.items.map(i => JSON.parse(i.content[0].text).status).join(','))
      socket.send(e)
    }, fail: error => local.abort(error) })
  try {
    socket = connectSeed({ key, signal, initial: live.initial, onFailure: error => local.abort(error),
      onEvent(e) {
        if (e.type === 'session.created') ready = true
        if (['session.created', 'session.updated', 'response.created', 'response.done', 'response.canceled', 'response.function_call_arguments.done',
          'input_audio_buffer.committed', 'conversation.item.input_audio_transcription.started',
          'conversation.item.input_audio_transcription.completed'].includes(e.type)) mark(e.type)
        live.receive(e)
      },
    })
    while (!ready && !signal.aborted) await delay(25)
    signal.throwIfAborted()
    picture = (async () => {
      while (!signal.aborted) {
        const shot = await driver.capture(target, signal)
        if (socket.image(await jpeg(shot.data))) frames++
        await delay(510, undefined, { signal })
      }
    })().catch(error => local.abort(error))
    let samples = source, offset = 0, speaking = false, end
    const started = performance.now()
    for (let i = 0; i < 1750; i++) {
      const due = started + i * 20
      if (due > performance.now()) await delay(due - performance.now())
      signal.throwIfAborted()
      if (performance.now() - due > 120) throw new Error('Audio clock stalled')
      if (!speaking && !end && frames > 0 && i >= 35) {
        speaking = true
        mark('audio-start')
      }
      const pcm = Buffer.alloc(640)
      if (speaking) {
        offset += samples.copy(pcm, 0, offset, offset + 640)
        if (offset === samples.length) {
          speaking = false
          end = performance.now()
          mark(corrected ? 'correction-end' : 'audio-end')
        }
      }
      socket.audio(pcm.toString('base64'))
      if (stats.dispatched && !firstInput) firstInput = performance.now()
      if (name === 'blue' && !corrected && end && firstInput && performance.now() > firstInput + 750) {
        corrected = true
        mark('correction-start')
        speaking = true
        samples = correction
        offset = 0
      }
      if (end && !speaking && performance.now() - end > (corrected ? 8000 : 1000 * times[name])) break
    }
    if (!frames || !end) throw new Error('Incomplete media input')
    mark('trial-end')
    return { source: 'seed-online', name, shortcut, frames, events, turns: live.turns, corrected: !!corrected }
  } catch (e) {
    console.log('SEED_PARTIAL', JSON.stringify({ name, frames, events, turns: live.turns }))
    throw e
  } finally {
    local.abort()
    socket?.close()
    await Promise.allSettled([picture, live.settle()])
  }
}

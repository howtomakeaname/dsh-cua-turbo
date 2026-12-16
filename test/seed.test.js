import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, chmod, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiKey, createSession, connectSeed, toolResults, voiceOptions } from '../src/realtime/seed.js'

test('realtime voice presets change only the output speaker and default to Xiaoya', () => {
  const base = createSession('test', [{ name: 'computer_use_1' }])
  assert.equal(base.session.audio.output.voice, 'multi_female_wenrouxiaoya_v3_uranus_bigtts')
  const ids = voiceOptions.map(option => option.id)
  assert.deepEqual(ids, ['xiaoya', 'yunzhou', 'zhixing', 'vv'])
  const voices = ids.map(id => {
    const session = createSession('test', base.session.tools, id)
    const speaker = session.session.audio.output.voice
    session.session.audio.output.voice = base.session.audio.output.voice
    assert.deepEqual(session, base)
    return speaker
  })
  assert.equal(new Set(voices).size, ids.length)
  assert.equal(voices.at(-1), 'zh_female_vv_jupiter_bigtts')
  for (const id of ['constructor', 'unknown', null, { voice: 'vv' }]) {
    assert.throws(() => createSession('test', [], id), /Unknown realtime voice/)
  }
})

test('credentials stay out of operations and must be private, regular files', async t => {
  const home = await mkdtemp(join(tmpdir(), 'skydive-key-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const dir = join(home, '.dsh'), path = join(dir, 'seed-realtime.key')
  await mkdir(dir)
  await assert.rejects(apiKey({}, home), /create/)
  await symlink('missing', path)
  await assert.rejects(apiKey({}, home))
  await rm(path)
  await writeFile(path, 'sample\n', { mode: 0o600 })
  assert.equal(await apiKey({}, home), 'sample')
  await chmod(path, 0o644)
  await assert.rejects(apiKey({}, home), /owner-only/)
  assert.equal(await apiKey({ DSH_SKYDIVE_SEED_API_KEY: 'example' }, home), 'example')
  await assert.rejects(apiKey({ DSH_SKYDIVE_SEED_API_KEY: 'x\ny' }, home), /format/)
})

function session(model) {
  let socket
  const sent = [], events = [], errors = [], controller = new AbortController()
  class Socket extends EventTarget {
    constructor(url, { headers }) {
      super()
      assert.equal(url, 'wss://openspeech.bytedance.com/api/v3/realtime')
      assert.equal(headers['X-Api-Key'], 'private')
      socket = this
      this.readyState = 1
      this.bufferedAmount = 0
    }
    send(data) { sent.push(JSON.parse(data)) }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')) }
    receive(type, body) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, ...body }) }))
    }
  }
  const client = connectSeed({ key: 'private', signal: controller.signal, model,
    initial: { type: 'session.create', session: { instructions: 'test', tools: [], voice: 'vv' } },
    onEvent: e => events.push(e), onFailure: e => errors.push(e.message) }, Socket)
  socket.dispatchEvent(new Event('open'))
  return { client, socket, sent, events, errors, controller }
}

test('wait for acknowledgement, bound image rate independently of PCM and ignore late events', () => {
  const { client, socket, sent, events, errors, controller } = session()
  const audio = Buffer.alloc(640).toString('base64')
  client.audio(audio)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].extension.video.frame_rate, 2)
  socket.receive('session.created')
  assert.ok(client.image('/9j/'))
  assert.equal(client.image('/9j/'), false)
  client.audio(audio)
  controller.abort()
  socket.receive('response.created')
  socket.receive('session.closed')
  client.audio(audio)
  assert.deepEqual(sent.map(e => e.type), ['session.create','input_image_buffer.append','input_audio_buffer.append','session.close'])
  assert.equal(events.length, 1)
  assert.equal(socket.readyState, 3)
  assert.deepEqual(errors, [])
  assert.ok(!JSON.stringify(sent).includes('private'))
})

test('batch results use original IDs and vendor errors never echo input', () => {
  const response = toolResults([{ id: 'a', result: { status: 'ok' } }, { id: 'b', result: { status: 'blocked' } }])
  assert.equal(response.type, 'conversation.item.create')
  assert.deepEqual(response.items.map(r => [r.call_id, r.role, JSON.parse(r.content[0].text).status]),
    [['a','tool','ok'], ['b','tool','blocked']])
  const { socket, errors } = session()
  socket.receive('error', { error: { message: 'private', code: 401 } })
  socket.close()
  assert.deepEqual(errors, ['Seed service error 401'])
})

test('the adapter maps normalized media, tool calls and receipts and retains the selected model after interruption', () => {
  const { socket, sent, client, events, controller } = session('test-revision')
  assert.equal(sent[0].session.model, 'test-revision')
  assert.equal(sent[0].session.audio.output.voice, 'zh_female_vv_jupiter_bigtts')
  socket.receive('session.created')
  socket.receive('conversation.item.input_audio_transcription.started')
  socket.receive('conversation.item.input_audio_transcription.completed', { transcript: '测试' })
  socket.receive('response.output_audio.delta', { delta: 'audio' })
  socket.receive('response.function_call_arguments.done', {
    items: { call_id: 'test1', function: { name: 'inspect_1', arguments: '{}' } },
  })
  socket.receive('tools.call', { items: [] })
  assert.deepEqual(events.map(e => e.type), ['session.created', 'speech.started', 'speech.completed',
    'response.audio.delta', 'tools.call'])
  assert.deepEqual(events.at(-1).items, [{ call_id: 'test1', name: 'inspect_1', arguments: '{}' }])
  client.send({ type: 'tools.result', items: [{ id: 'test1', result: { status: 'observed' } }] })
  assert.equal(sent.at(-1).items[0].call_id, 'test1')
  assert.equal(sent.at(-1).type, 'conversation.item.create')
  client.send({ type: 'session.update', session: { tools: [] } })
  assert.equal(sent.at(-1).session.model, sent[0].session.model)
  controller.abort()
})

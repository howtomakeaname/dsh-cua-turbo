import assert from 'node:assert/strict'
import { chmod, readFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveProvider } from '../src/realtime/providers.js'
import { conversation } from '../src/realtime/session.js'
import { metrics, run } from '../src/run.js'
import { fixture } from './fixture.js'

const endpoint = 'ws://127.0.0.1:8765/voice'
const bridge = { DSH_SKYDIVE_REALTIME_PROVIDER: 'bridge', DSH_SKYDIVE_REALTIME_BRIDGE_URL: endpoint,
  DSH_SKYDIVE_REALTIME_MODEL: 'local/test', DSH_SKYDIVE_SEED_API_KEY: 'private' }

test('selection is explicit, private, independent of credentials and never merged across providers', async t => {
  const home = await mkdtemp(join(tmpdir(), 'realtime-settings-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const dir = join(home, '.dsh'), path = join(dir, 'skydive-realtime.json')
  await mkdir(dir)
  assert.equal(await resolveProvider({ DSH_SKYDIVE_SEED_API_KEY: 'example' }, home), undefined)
  const write = text => writeFile(path, text, { mode: 0o600 })
  await write(JSON.stringify({ provider: 'bridge', endpoint }))
  assert.equal((await resolveProvider({}, home)).id, 'bridge')
  const cloud = await resolveProvider({ DSH_SKYDIVE_REALTIME_PROVIDER: 'seed' }, home)
  assert.equal(cloud.id, 'seed')
  await assert.rejects(cloud.lookup(), /create/)
  await writeFile(join(dir, 'seed-realtime.key'), 'example', { mode: 0o600 })
  assert.equal(await cloud.lookup(), 'example')
  await assert.rejects(resolveProvider({ DSH_SKYDIVE_REALTIME_PROVIDER: 'bridge' }, home), /loopback|127\.0\.0\.1/)
  for (const text of ['private', 'null', '{}', '{"provider":"constructor"}',
    '{"provider":"bridge","apiKey":"private"}', '{"provider":"seed","endpoint":"private"}',
    '{"provider":"seed","model":"private\\n"}']) {
    await write(text)
    await assert.rejects(resolveProvider({}, home), error => !error.message.includes('private'))
  }
  await chmod(path, 0o644)
  await assert.rejects(resolveProvider({}, home), /owner-only/)
  await rm(path)
  await symlink('seed-realtime.key', path)
  await assert.rejects(resolveProvider({}, home), /owner-only/)
})

test('bridge refuses arbitrary network destinations, URL credentials and missing selection', async () => {
  for (const url of ['ws://localhost:8765/', 'wss://example.org/voice', 'ws://127.0.0.1:80',
    endpoint + '?token=private', endpoint + '#fragment', 'ws://127.0.0.1:8765@site.example/',
    'ws://127.0.0.1:8765.evil.example', 'ws://127.0.0.1:65536', 'ws://[::]:8765/']) {
    await assert.rejects(resolveProvider({ ...bridge, DSH_SKYDIVE_REALTIME_BRIDGE_URL: url }), /127\.0\.0\.1/)
  }
  for (const provider of ['', 'unknown', 'toString', '../other.js']) {
    await assert.rejects(resolveProvider({ ...bridge, DSH_SKYDIVE_REALTIME_PROVIDER: provider }), /registered/)
  }
})

test('a bridge can hear, see, request desktop actions, receive receipts and handle takeover without cloud state', async () => {
  const docs = await readFile(new URL('../docs/realtime-bridge.md', import.meta.url), 'utf8')
  const [handshake, incoming, receipt] = [...docs.matchAll(/^```json\n([\s\S]*?)\n```$/gm)].map(m => JSON.parse(m[1]))
  const provider = await resolveProvider(bridge)
  assert.equal(provider.lookup, undefined)
  const sent = [], ui = [], errors = [], driver = fixture()
  let socket, client
  const ctl = new AbortController()
  const fail = error => errors.push(error.message)
  const loop = conversation({
    target: { app: 'Example', windowId: 'main', mode: 'background' },
    driver: { execute: (args, signal, stats) => run(args, driver, signal, stats) },
    signal: ctl.signal, stats: metrics(), fail, notify: e => ui.push(e), send: e => client.send(e),
  })
  class LocalSocket extends EventTarget {
    constructor(url, options) {
      super()
      assert.equal(url, endpoint)
      assert.equal(options, undefined)
      socket = this
      this.readyState = 1
      this.bufferedAmount = 0
    }
    send(value) { sent.push(JSON.parse(value)) }
    receive(type, fields) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, ...fields }) }))
    }
    close() { this.readyState = 3 }
  }
  client = provider.connect({ initial: loop.initial, signal: ctl.signal, key: 'private',
    onEvent: loop.receive, onFailure: fail }, LocalSocket)
  socket.dispatchEvent(new Event('open'))
  assert.equal(sent[0].session.model, 'local/test')
  assert.equal(sent[0].type, handshake.type)
  assert.deepEqual(sent[0].media, handshake.media)
  assert.equal(sent[0].version, handshake.version)
  const request = { items: [{ name: 'apply_1', call_id: 'job', arguments: '{"button":"Increment"}' }] }
  socket.receive('tools.call', request)
  socket.receive('session.created')
  client.audio(Buffer.alloc(640).toString('base64'))
  assert.ok(client.image('/9j/'))
  assert.deepEqual(sent.slice(1).map(e => e.type), ['input.audio', 'input.image'])
  socket.receive('speech.started')
  socket.receive('speech.completed', { transcript: '查看窗口并点击 Increment' })
  socket.receive(incoming.type, incoming)
  await loop.settle()
  assert.equal(sent.at(-1).type, receipt.type)
  assert.equal(sent.at(-1).items[0].id, receipt.items[0].id)
  assert.equal(sent.at(-1).items[0].result.status, receipt.items[0].result.status)
  socket.receive('tools.call', request)
  await loop.settle()
  assert.equal(driver.calls.filter(c => c.method === 'invoke').length, 1)
  assert.equal(sent.at(-1).type, 'tools.result')
  assert.equal(sent.at(-1).items[0].id, 'job')
  assert.equal(sent.at(-1).items[0].result.status, 'dispatched')
  socket.receive('response.created')
  socket.receive('response.audio.delta', { audio: 'example' })
  assert.equal(ui.at(-1).play, 'example')
  loop.takeover(true)
  assert.deepEqual(sent.slice(-2).map(e => e.type), ['response.cancel', 'session.update'])
  assert.equal(sent.at(-1).session.tools[0].name, 'inspect_2')
  assert.equal(JSON.stringify(sent).includes('private'), false)
  ctl.abort()
  socket.receive('session.closed')
  assert.equal(socket.readyState, 3)
  assert.deepEqual(errors, [])
})

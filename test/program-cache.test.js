import assert from 'node:assert/strict'
import test from 'node:test'
import { fork } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createProgramGeneration } from '../src/program-cache.js'

function graph(directory, version) {
  writeFileSync(join(directory, 'single.js'), "export { value, meta } from './run.js'\n")
  writeFileSync(join(directory, 'run.js'), "export { value, meta } from './surface.js'\n")
  writeFileSync(join(directory, 'surface.js'),
    `export const value = ${JSON.stringify(version)}\nexport const meta = import.meta.url\n`)
}

function worker() {
  const directory = mkdtempSync(join(tmpdir(), 'skydive-worker-'))
  const file = join(directory, 'worker.mjs')
  writeFileSync(file, [
    "import { pathToFileURL } from 'node:url'",
    "process.on('message', async ({ id, url }) => {",
    "  try { const mod = await import(url); process.send({ id, value: mod.value, meta: mod.meta, pid: process.pid }) }",
    "  catch (error) { process.send({ id, error: error.message, pid: process.pid }) }",
    "});",
    "process.send({ ready: true, pid: process.pid });",
  ].join('\n'))
  const child = fork(file, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  let id = 0
  const waiting = new Map()
  child.on('message', message => {
    if (message.id && waiting.has(message.id)) {
      waiting.get(message.id)(message)
      waiting.delete(message.id)
    }
  })
  const ready = new Promise(resolve => child.once('message', resolve))
  return {
    ready,
    import: url => new Promise(resolve => {
      const current = ++id
      waiting.set(current, resolve)
      child.send({ id: current, url })
    }),
    close: () => { child.kill(); rmSync(directory, { recursive: true, force: true }) },
  }
}

test('a live PTC worker keeps an upgraded dependency graph in a fresh generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skydive-generation-'))
  const source = join(root, 'src'), cache = join(root, 'cache')
  mkdirSync(source)
  graph(source, 'v1')
  const first = createProgramGeneration({ sourceDir: source, cacheRoot: cache })
  assert.ok(existsSync(join(first.directory, 'package.json')))
  assert.equal(JSON.parse(readFileSync(join(first.directory, 'package.json'), 'utf8')).type, 'module')
  const live = worker()
  try {
    const hello = await live.ready
    assert.equal(hello.ready, true)
    const old = await live.import(pathToFileURL(join(source, 'single.js')).href + '?rev=1')
    assert.equal(old.value, 'v1')

    graph(source, 'v2')
    const second = createProgramGeneration({ sourceDir: source, cacheRoot: cache })
    assert.notEqual(second.hash, first.hash)
    // Negative control: only cache-busting the entry cannot refresh its static
    // dependency in Node's native ESM cache.
    const mixed = await live.import(pathToFileURL(join(source, 'single.js')).href + '?rev=2')
    assert.equal(mixed.value, 'v1')
    // A content-addressed directory gives the whole graph new module URLs.
    const next = await live.import(second.file('single.js'))
    assert.equal(next.value, 'v2')
    assert.equal(next.pid, hello.pid)
    const pinned = await live.import(first.file('single.js'))
    assert.equal(pinned.value, 'v1')
    assert.notEqual(pinned.meta, next.meta)
    // Same bytes are deterministic and reuse one complete generation.
    assert.equal(createProgramGeneration({ sourceDir: source, cacheRoot: cache }).hash, second.hash)
  } finally {
    live.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('program generation materialization is deterministic and validates its manifest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skydive-generation-'))
  try {
    const a = join(root, 'a'), b = join(root, 'b'), cache = join(root, 'cache')
    mkdirSync(a); mkdirSync(b)
    graph(a, 'same'); graph(b, 'same')
    const left = createProgramGeneration({ sourceDir: a, cacheRoot: cache })
    const right = createProgramGeneration({ sourceDir: b, cacheRoot: cache })
    assert.equal(left.hash, right.hash)
    assert.equal(left.directory, right.directory)
    const manifest = JSON.parse(readFileSync(join(left.directory, '.manifest.json'), 'utf8'))
    assert.deepEqual(manifest.files, ['run.js', 'single.js', 'surface.js'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
